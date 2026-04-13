import { apiRequest } from '../api/client.js';

class ObjectDetectionService {
  constructor() {
    this.isRunning = false;
    this.detectionInterval = null;
    this.videoElement = null;
    this.canvas = document.createElement('canvas');
    this.sessionId = null;
    this.onDetectionCallback = null;
    this.onErrorCallback = null;

    this.config = {
      intervalMs: 4000,
      framesPerInterval: 2,
      frameDelayMs: 2000,
      confThreshold: 0.6,
      useCoco: true,
      maxRetries: 3,

      adaptiveInterval: true,
      minIntervalMs: 2000,
      maxIntervalMs: 4000,

      debounceEnabled: true,
      debounceWindowMs: 5000,
    };

    this.stats = {
      totalChecks: 0,
      violationsDetected: 0,
      lastCheckTime: null,
      lastViolationTime: null,
      errors: 0,
      framesCaptured: 0,
      adaptiveIntervalActive: false
    };

    this.recentDetections = new Map();

    this.pendingCaptures = [];
  }

  async start(videoElement, options = {}) {
    if (this.isRunning) {
      console.warn('Object detection already running');
      return;
    }

    const {
      sessionId,
      intervalMs = 4000,
      framesPerInterval = 2,
      frameDelayMs = 2000,
      confThreshold = 0.6,
      useCoco = true,
      onDetection = null,
      onError = null,
      adaptiveInterval = true
    } = options;

    this.videoElement = videoElement;
    this.sessionId = sessionId;
    this.onDetectionCallback = onDetection;
    this.onErrorCallback = onError;
    this.config.intervalMs = intervalMs;
    this.config.framesPerInterval = framesPerInterval;
    this.config.frameDelayMs = frameDelayMs;
    this.config.confThreshold = confThreshold;
    this.config.useCoco = useCoco;
    this.config.adaptiveInterval = adaptiveInterval;
    this.isRunning = true;

    console.log('🔍 Starting object detection (optimized)...', {
      sessionId,
      intervalMs,
      framesPerInterval,
      frameDelayMs,
      confThreshold,
      useCoco,
      adaptiveInterval
    });

    this.stats.totalChecks = 0;
    this.stats.violationsDetected = 0;
    this.stats.errors = 0;
    this.stats.framesCaptured = 0;
    this.stats.adaptiveIntervalActive = false;
    this.recentDetections.clear();
    this.pendingCaptures = [];

    this.detectionInterval = setInterval(() => {
      this.captureMultipleFrames();
    }, this.config.intervalMs);

    await this.captureMultipleFrames();
  }

  stop() {
    if (!this.isRunning) {
      return;
    }

    this.isRunning = false;

    if (this.detectionInterval) {
      clearInterval(this.detectionInterval);
      this.detectionInterval = null;
    }

    console.log('🛑 Object detection stopped', this.getStats());
  }

  async captureMultipleFrames() {
    if (!this.isRunning || !this.videoElement) {
      return;
    }

    const { framesPerInterval, frameDelayMs } = this.config;
    const results = [];

    for (let i = 0; i < framesPerInterval; i++) {
      if (!this.isRunning) break;

      if (i > 0) {
        await new Promise(resolve => setTimeout(resolve, frameDelayMs));
      }

      const result = await this.captureAndDetect();
      if (result) {
        results.push(result);
      }
    }

    if (results.length > 0) {
      this.processMultipleResults(results);
    }
  }

  processMultipleResults(results) {

    const allDetections = [];
    let hasProhibitedItems = false;
    let prohibitedCount = 0;

    results.forEach(result => {
      if (result.detections) {
        allDetections.push(...result.detections);
      }
      if (result.has_prohibited_items) {
        hasProhibitedItems = true;
        prohibitedCount += result.prohibited_count || 0;
      }
    });

    const uniqueDetections = this.deduplicateDetections(allDetections);

    const mergedResult = {
      success: true,
      detections: uniqueDetections,
      count: uniqueDetections.length,
      has_prohibited_items: hasProhibitedItems,
      prohibited_count: uniqueDetections.filter(d =>
        d.severity && d.severity !== 'allowed' && d.severity !== 'unknown'
      ).length,
      summary: this.calculateSummary(uniqueDetections),
      frames_processed: results.length
    };

    if (mergedResult.count > 0 && this.onDetectionCallback) {
      this.onDetectionCallback(mergedResult);
    }

    if (this.config.adaptiveInterval) {
      this.adjustInterval(hasProhibitedItems);
    }

    if (mergedResult.count > 0) {
      console.log(`🔍 Objects detected (${results.length} frames):`, {
        total: mergedResult.count,
        prohibited: mergedResult.prohibited_count,
        items: mergedResult.detections.map(d => d.class_vi).join(', ')
      });
    }
  }

  deduplicateDetections(detections) {
    if (!this.config.debounceEnabled) {
      return detections;
    }

    const now = Date.now();
    const unique = [];
    const seen = new Set();

    detections.forEach(det => {
      const key = `${det.class}_${det.severity}`;
      const lastSeen = this.recentDetections.get(key);

      if (!lastSeen || (now - lastSeen) > this.config.debounceWindowMs) {
        if (!seen.has(key)) {
          unique.push(det);
          seen.add(key);
          this.recentDetections.set(key, now);
        }
      }
    });

    this.recentDetections.forEach((time, key) => {
      if (now - time > this.config.debounceWindowMs * 2) {
        this.recentDetections.delete(key);
      }
    });

    return unique;
  }

  calculateSummary(detections) {
    const summary = { high: 0, medium: 0, low: 0 };
    detections.forEach(det => {
      if (det.severity && summary.hasOwnProperty(det.severity)) {
        summary[det.severity]++;
      }
    });
    return summary;
  }

  adjustInterval(hasProhibitedItems) {
    const currentInterval = this.config.intervalMs;
    let newInterval = currentInterval;

    if (hasProhibitedItems) {

      newInterval = this.config.minIntervalMs;
      if (!this.stats.adaptiveIntervalActive) {
        console.log(`⚡ Adaptive interval: Reducing to ${newInterval}ms (prohibited items detected)`);
        this.stats.adaptiveIntervalActive = true;
      }
    } else {

      newInterval = Math.min(
        currentInterval + 500,
        this.config.maxIntervalMs
      );
      if (this.stats.adaptiveIntervalActive && newInterval >= this.config.maxIntervalMs) {
        console.log(`⚡ Adaptive interval: Returning to ${newInterval}ms (no prohibited items)`);
        this.stats.adaptiveIntervalActive = false;
      }
    }

    if (newInterval !== currentInterval) {
      this.config.intervalMs = newInterval;
      clearInterval(this.detectionInterval);
      this.detectionInterval = setInterval(() => {
        this.captureMultipleFrames();
      }, newInterval);
    }
  }

  async captureAndDetect() {
    if (!this.isRunning || !this.videoElement) {
      return null;
    }

    try {

      const imageData = this.captureFrame();

      if (!imageData) {
        return null;
      }

      this.stats.framesCaptured++;

      const result = await this.detectObjects(imageData);

      this.stats.totalChecks++;
      this.stats.lastCheckTime = new Date();

      if (result.has_prohibited_items) {
        this.stats.violationsDetected++;
        this.stats.lastViolationTime = new Date();
      }

      return result;

    } catch (error) {
      this.stats.errors++;
      console.error('Object detection error:', error);

      if (this.onErrorCallback) {
        this.onErrorCallback(error);
      }

      return null;
    }
  }

  calculateBrightness(imageData) {
    const data = imageData.data;
    let sum = 0;
    let count = 0;

    for (let i = 0; i < data.length; i += 16) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      const brightness = (r * 0.299 + g * 0.587 + b * 0.114);
      sum += brightness;
      count++;
    }

    return count > 0 ? sum / count : 0;
  }

  captureFrame() {
    if (!this.videoElement || this.videoElement.readyState !== 4) {
      return null;
    }

    try {
      const { videoWidth, videoHeight } = this.videoElement;

      if (videoWidth === 0 || videoHeight === 0) {
        return null;
      }

      const MAX_SIZE = 640;
      let targetWidth = videoWidth;
      let targetHeight = videoHeight;

      if (videoWidth > MAX_SIZE || videoHeight > MAX_SIZE) {
        const scale = Math.min(MAX_SIZE / videoWidth, MAX_SIZE / videoHeight);
        targetWidth = Math.floor(videoWidth * scale);
        targetHeight = Math.floor(videoHeight * scale);
      }

      this.canvas.width = targetWidth;
      this.canvas.height = targetHeight;

      const ctx = this.canvas.getContext('2d');
      ctx.drawImage(this.videoElement, 0, 0, targetWidth, targetHeight);

      const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
      const brightness = this.calculateBrightness(imageData);

      if (brightness < 30) {
        console.warn(`⚠️ Image too dark (brightness: ${brightness.toFixed(1)}), skipping detection`);
        return null;
      }

      if (brightness > 220) {
        console.warn(`⚠️ Image too bright (brightness: ${brightness.toFixed(1)}), skipping detection`);
        return null;
      }

      return this.canvas.toDataURL('image/jpeg', 0.9);

    } catch (error) {
      console.error('Frame capture error:', error);
      return null;
    }
  }

  async detectObjects(imageData) {
    try {
      const result = await apiRequest(
        '/api/monitoring/detect-objects',
        {
          method: 'POST',
          body: JSON.stringify({
            sessionId: this.sessionId,
            imageData
          })
        }
      );

      return result;

    } catch (error) {
      console.error('Object detection API error:', error);

      if (error.message) {
        throw new Error(error.message || 'Detection failed');
      } else {
        throw new Error('Network error: Cannot reach detection service');
      }
    }
  }

  getStats() {
    return {
      isRunning: this.isRunning,
      ...this.stats,
      config: { ...this.config }
    };
  }

  updateConfig(newConfig) {
    this.config = {
      ...this.config,
      ...newConfig
    };

    if (this.isRunning && newConfig.intervalMs) {
      clearInterval(this.detectionInterval);
      this.detectionInterval = setInterval(() => {
        this.captureMultipleFrames();
      }, this.config.intervalMs);
    }
  }

  async checkServiceStatus() {
    try {
      const result = await apiRequest('/api/monitoring/object-detection/status');
      return result;
    } catch (error) {
      console.error('Failed to check service status:', error);
      return {
        success: false,
        isAvailable: false,
        error: error.message
      };
    }
  }
}

export default ObjectDetectionService;
