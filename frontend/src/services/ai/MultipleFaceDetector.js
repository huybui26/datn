class MultipleFaceDetector {
  constructor(options = {}) {

    this.options = {
      minDetectionConfidence: 0.5,
      multipleFaceThreshold: 3000,
      violationCooldown: 10000,
      modelComplexity: 0,
      enableLogging: true,
      ...options
    };

    this.faceDetection = null;
    this.isInitialized = false;

    this.multipleFaceStartTime = null;
    this.currentFaceCount = 0;
    this.lastViolationTime = 0;
    this.isProcessing = false;

    this.stats = {
      totalFramesProcessed: 0,
      singleFaceFrames: 0,
      multipleFaceFrames: 0,
      noFaceFrames: 0,
      violationsReported: 0,
      averageProcessingTime: 0
    };

    this.onViolationCallback = null;
    this.onStatusChangeCallback = null;

    this.onResults = this.onResults.bind(this);
  }

  async initialize() {
    if (this.isInitialized) {
      this.log('Already initialized');
      return;
    }

    try {
      this.log('Initializing MediaPipe Face Detection...');
      const startTime = performance.now();

      const { FaceDetection } = await import('@mediapipe/face_detection');

      this.faceDetection = new FaceDetection({
        locateFile: (file) => {

          if (!file) {
            console.warn('[MultipleFaceDetector] locateFile called with undefined file');
            return '';
          }
          const url = `https://cdn.jsdelivr.net/npm/@mediapipe/face_detection/${file}`;
          return url;
        }
      });

      this.faceDetection.setOptions({
        model: 'short',
        minDetectionConfidence: this.options.minDetectionConfidence
      });

      this.faceDetection.onResults(this.onResults);

      this.isInitialized = true;

      const loadTime = (performance.now() - startTime).toFixed(2);
      this.log(`✅ Face Detection initialized in ${loadTime}ms`);

    } catch (error) {
      console.error('❌ Failed to initialize Face Detection:', error);
      throw new Error(`MediaPipe initialization failed: ${error.message}`);
    }
  }

  async detectFaces(videoElement) {
    if (!this.isInitialized) {
      throw new Error('Detector not initialized. Call initialize() first.');
    }

    if (!videoElement || videoElement.readyState !== 4) {
      this.log('Video not ready', 'warn');
      return;
    }

    if (this.isProcessing) {
      this.log('Already processing, skipping frame', 'debug');
      return;
    }

    try {
      this.isProcessing = true;
      const startTime = performance.now();

      await this.faceDetection.send({ image: videoElement });

      const processingTime = performance.now() - startTime;
      this.updateProcessingStats(processingTime);

    } catch (error) {
      console.error('Error during face detection:', error);
    } finally {
      this.isProcessing = false;
    }
  }

  onResults(results) {
    const detections = results.detections || [];
    const faceCount = detections.length;
    const now = Date.now();

    this.currentFaceCount = faceCount;
    this.stats.totalFramesProcessed++;

    if (this.onStatusChangeCallback) {
      this.onStatusChangeCallback({
        faceCount,
        status: this.getStatus(faceCount),
        timestamp: now
      });
    }

    if (faceCount === 0) {
      this.handleNoFace();
    } else if (faceCount === 1) {
      this.handleSingleFace(detections[0]);
    } else {
      this.handleMultipleFaces(detections);
    }
  }

  handleNoFace() {
    this.stats.noFaceFrames++;

    this.multipleFaceStartTime = null;

    this.log('No face detected', 'debug');

  }

  handleSingleFace(detection) {
    this.stats.singleFaceFrames++;

    this.multipleFaceStartTime = null;

    this.log(`✅ Single face detected (confidence: ${(detection.score * 100).toFixed(1)}%)`, 'debug');
  }

  handleMultipleFaces(detections) {
    this.stats.multipleFaceFrames++;

    const now = Date.now();
    const faceCount = detections.length;

    const mainStudent = this.findMainStudent(detections);
    const helpers = detections.filter(d => d !== mainStudent);

    this.log(`⚠️ Multiple faces detected: ${faceCount} (${helpers.length} potential helpers)`, 'warn');

    if (!this.multipleFaceStartTime) {
      this.multipleFaceStartTime = now;
      this.log(`🕐 Starting multiple face timer (threshold: ${this.options.multipleFaceThreshold}ms)`);
    }

    const duration = now - this.multipleFaceStartTime;

    if (duration >= this.options.multipleFaceThreshold) {

      const timeSinceLastViolation = now - this.lastViolationTime;

      if (timeSinceLastViolation >= this.options.violationCooldown) {

        this.reportViolation({
          type: 'multiple_faces',
          severity: 'critical',
          description: `Phát hiện ${faceCount} người trong khung hình`,
          evidence: {
            faceCount: faceCount,
            duration: Math.round(duration / 1000),
            mainStudentConfidence: (mainStudent.score * 100).toFixed(1),
            helperCount: helpers.length,
            allConfidences: detections.map(d => (d.score * 100).toFixed(1)),
            timestamp: new Date().toISOString()
          }
        });

        this.lastViolationTime = now;
        this.stats.violationsReported++;

        this.multipleFaceStartTime = now;
      } else {
        this.log(`⏳ Violation cooldown active (${Math.round((this.options.violationCooldown - timeSinceLastViolation) / 1000)}s remaining)`, 'debug');
      }
    } else {
      const remaining = Math.round((this.options.multipleFaceThreshold - duration) / 1000);
      this.log(`⏱️ Multiple faces for ${Math.round(duration / 1000)}s (${remaining}s until violation)`, 'debug');
    }
  }

  findMainStudent(detections) {
    if (detections.length === 0) return null;
    if (detections.length === 1) return detections[0];

    let mainStudent = detections[0];
    let bestScore = -Infinity;

    detections.forEach(detection => {
      const bbox = detection.boundingBox;

      const faceCenterX = bbox.xCenter;
      const faceCenterY = bbox.yCenter;

      const centerX = 0.5;
      const centerY = 0.5;

      const distanceToCenter = Math.sqrt(
        Math.pow(faceCenterX - centerX, 2) +
        Math.pow(faceCenterY - centerY, 2)
      );

      const faceSize = bbox.width * bbox.height;

      const score = (faceSize * 2) - distanceToCenter;

      if (score > bestScore) {
        bestScore = score;
        mainStudent = detection;
      }
    });

    return mainStudent;
  }

  reportViolation(violation) {
    this.log(`🚨 VIOLATION REPORTED: ${violation.type}`, 'error');

    violation.timestamp = violation.timestamp || new Date();

    if (this.onViolationCallback) {
      this.onViolationCallback(violation);
    } else {
      console.warn('No violation callback set!');
    }
  }

  getStatus(faceCount) {
    if (faceCount === 0) return 'no_face';
    if (faceCount === 1) return 'normal';
    return 'multiple_faces';
  }

  updateProcessingStats(processingTime) {
    const totalFrames = this.stats.totalFramesProcessed;
    const currentAvg = this.stats.averageProcessingTime;

    this.stats.averageProcessingTime = (
      (currentAvg * (totalFrames - 1) + processingTime) / totalFrames
    );
  }

  setViolationCallback(callback) {
    if (typeof callback !== 'function') {
      throw new Error('Callback must be a function');
    }
    this.onViolationCallback = callback;
  }

  setStatusChangeCallback(callback) {
    if (typeof callback !== 'function') {
      throw new Error('Callback must be a function');
    }
    this.onStatusChangeCallback = callback;
  }

  getStats() {
    return {
      ...this.stats,
      currentFaceCount: this.currentFaceCount,
      isInitialized: this.isInitialized,
      isProcessing: this.isProcessing,
      multipleFaceTimerActive: this.multipleFaceStartTime !== null,
      averageProcessingTime: Math.round(this.stats.averageProcessingTime)
    };
  }

  resetStats() {
    this.stats = {
      totalFramesProcessed: 0,
      singleFaceFrames: 0,
      multipleFaceFrames: 0,
      noFaceFrames: 0,
      violationsReported: 0,
      averageProcessingTime: 0
    };
    this.log('Statistics reset');
  }

  cleanup() {
    if (this.faceDetection) {
      this.faceDetection.close();
      this.faceDetection = null;
    }

    this.isInitialized = false;
    this.multipleFaceStartTime = null;
    this.currentFaceCount = 0;
    this.isProcessing = false;

    this.log('✅ Detector cleaned up');
  }

  log(message, level = 'log') {
    if (!this.options.enableLogging && level === 'debug') return;

    const prefix = '[MultipleFaceDetector]';

    switch (level) {
      case 'warn':
        console.warn(prefix, message);
        break;
      case 'error':
        console.error(prefix, message);
        break;
      case 'debug':
        if (this.options.enableLogging) {
          console.log(prefix, message);
        }
        break;
      default:
        console.log(prefix, message);
    }
  }
}

export default MultipleFaceDetector;
