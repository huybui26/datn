class AIMonitoringService {
  constructor(options = {}) {

    this.options = {

      detectionInterval: 500,

      enableFaceDetection: true,
      enableGazeDetection: true,

      videoWidth: 640,
      videoHeight: 480,
      facingMode: 'user',

      faceDetectorConfig: {},
      gazeDetectorConfig: {},

      onInitialized: null,
      onCameraReady: null,
      onStatusChange: null,
      onError: null,

      enableLogging: true,

      ...options
    };

    this.faceDetector = null;
    this.gazeDetector = null;

    this.videoElement = null;
    this.mediaStream = null;
    this.cameraReady = false;

    this.isInitialized = false;
    this.isMonitoring = false;
    this.detectionIntervalId = null;

    this.violationCallback = null;
    this.statusChangeCallback = null;

    this.stats = {
      startTime: null,
      totalDetections: 0,
      faceDetections: 0,
      gazeDetections: 0,
      totalViolations: 0,
      faceViolations: 0,
      gazeViolations: 0,
      errors: 0,
      averageDetectionTime: 0
    };

    this.violations = [];

    this.handleFaceViolation = this.handleFaceViolation.bind(this);
    this.handleGazeViolation = this.handleGazeViolation.bind(this);
    this.handleStatusChange = this.handleStatusChange.bind(this);
  }

  async initialize() {
    if (this.isInitialized) {
      this.log('Already initialized');
      return;
    }

    try {
      this.log('🚀 Initializing AIMonitoringService...');
      const startTime = performance.now();

      await this.initializeDetectors();

      await this.setupCamera();

      this.isInitialized = true;

      const duration = (performance.now() - startTime).toFixed(2);
      this.log(`✅ AIMonitoringService initialized in ${duration}ms`);

      if (this.options.onInitialized) {
        this.options.onInitialized();
      }

    } catch (error) {
      this.handleError('Initialization failed', error);
      throw error;
    }
  }

  async initializeDetectors() {
    this.log('Initializing AI detectors...');

    if (this.options.enableFaceDetection) {
      try {
        this.log('Loading MultipleFaceDetector...');

        const { default: MultipleFaceDetector } = await import('./ai/MultipleFaceDetector.js');
        this.faceDetector = new MultipleFaceDetector(this.options.faceDetectorConfig);

        await this.faceDetector.initialize();
        this.faceDetector.setViolationCallback(this.handleFaceViolation);
        this.log('✅ MultipleFaceDetector ready');

        this.log('⏳ Waiting 2 seconds before loading Face Mesh...');
        await new Promise(resolve => setTimeout(resolve, 2000));
      } catch (error) {
        this.log('⚠️ Failed to initialize MultipleFaceDetector: ' + error.message, 'warn');
        this.options.enableFaceDetection = false;
      }
    }

    if (this.options.enableGazeDetection) {
      try {
        this.log('Loading GazeDirectionDetector...');

        const { default: GazeDirectionDetector } = await import('./ai/GazeDirectionDetector.js');
        this.gazeDetector = new GazeDirectionDetector(this.options.gazeDetectorConfig);

        await this.gazeDetector.initialize();
        this.gazeDetector.setViolationCallback(this.handleGazeViolation);
        this.gazeDetector.setStatusChangeCallback(this.handleStatusChange);
        this.log('✅ GazeDirectionDetector ready');

        this.log('⏳ Waiting 2 seconds before loading Pose...');
        await new Promise(resolve => setTimeout(resolve, 2000));
      } catch (error) {
        this.log('⚠️ Failed to initialize GazeDirectionDetector: ' + error.message, 'warn');
        this.options.enableGazeDetection = false;
      }
    }

    if (!this.faceDetector && !this.gazeDetector) {
      throw new Error('Failed to initialize any AI detectors');
    }

    this.log('✅ All detectors initialized');
  }

  async setupCamera() {
    this.log('Setting up camera...');

    try {

      this.videoElement = document.createElement('video');
      this.videoElement.setAttribute('playsinline', '');
      this.videoElement.setAttribute('autoplay', '');
      this.videoElement.muted = true;
      this.videoElement.width = this.options.videoWidth;
      this.videoElement.height = this.options.videoHeight;

      const constraints = {
        video: {
          width: { ideal: this.options.videoWidth },
          height: { ideal: this.options.videoHeight },
          facingMode: this.options.facingMode
        },
        audio: false
      };

      this.mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
      this.videoElement.srcObject = this.mediaStream;

      await new Promise((resolve, reject) => {
        this.videoElement.onloadedmetadata = () => {
          this.videoElement.play()
            .then(resolve)
            .catch(reject);
        };

        setTimeout(() => reject(new Error('Camera timeout')), 10000);
      });

      this.cameraReady = true;
      this.log('✅ Camera ready');

      if (this.options.onCameraReady) {
        this.options.onCameraReady(this.videoElement);
      }

    } catch (error) {
      this.handleError('Camera setup failed', error);
      throw new Error(`Camera setup failed: ${error.message}`);
    }
  }

  async startMonitoring() {
    if (!this.isInitialized) {
      throw new Error('Not initialized. Call initialize() first.');
    }

    if (this.isMonitoring) {
      this.log('Already monitoring');
      return;
    }

    if (!this.cameraReady) {
      throw new Error('Camera not ready');
    }

    this.log('▶️ Starting AI monitoring...');

    this.isMonitoring = true;
    this.stats.startTime = Date.now();

    this.detectionIntervalId = setInterval(() => {
      this.runDetection();
    }, this.options.detectionInterval);

    this.log(`✅ AI monitoring started (${this.options.detectionInterval}ms interval)`);
  }

  stopMonitoring() {
    if (!this.isMonitoring) {
      this.log('Not monitoring');
      return;
    }

    this.log('⏸️ Stopping AI monitoring...');

    if (this.detectionIntervalId) {
      clearInterval(this.detectionIntervalId);
      this.detectionIntervalId = null;
    }

    this.isMonitoring = false;

    this.log('✅ AI monitoring stopped');
  }

  async runDetection() {
    if (!this.videoElement || !this.cameraReady) {
      return;
    }

    const startTime = performance.now();

    try {
      this.stats.totalDetections++;

      const promises = [];

      if (this.faceDetector && this.options.enableFaceDetection) {
        promises.push(
          this.faceDetector.detectFaces(this.videoElement).then(() => {
            this.stats.faceDetections++;
          })
        );
      }

      if (this.gazeDetector && this.options.enableGazeDetection) {
        promises.push(
          this.gazeDetector.detectGaze(this.videoElement).then(() => {
            this.stats.gazeDetections++;
          })
        );
      }

      await Promise.all(promises);

      const detectionTime = performance.now() - startTime;
      this.updateDetectionTime(detectionTime);

    } catch (error) {
      this.stats.errors++;
      this.handleError('Detection error', error);
    }
  }

  handleFaceViolation(violation) {
    violation.source = 'face_detector';
    violation.phase = 'Phase 1';

    this.stats.totalViolations++;
    this.stats.faceViolations++;

    this.violations.push(violation);

    this.log(`🚨 Face violation: ${violation.type}`, 'warn');

    if (this.violationCallback) {
      this.violationCallback(violation);
    }
  }

  handleGazeViolation(violation) {
    violation.source = 'gaze_detector';
    violation.phase = 'Phase 2';

    this.stats.totalViolations++;
    this.stats.gazeViolations++;

    this.violations.push(violation);

    this.log(`🚨 Gaze violation: ${violation.type}`, 'warn');

    if (this.violationCallback) {
      this.violationCallback(violation);
    }
  }

  handleStatusChange(status) {
    if (!status.source) {
      status.source = 'unknown';
    }

    if (this.statusChangeCallback) {
      this.statusChangeCallback(status);
    }

    if (this.options.onStatusChange) {
      this.options.onStatusChange(status);
    }
  }

  setViolationCallback(callback) {
    if (typeof callback !== 'function') {
      throw new Error('Callback must be a function');
    }
    this.violationCallback = callback;
  }

  setStatusChangeCallback(callback) {
    if (typeof callback !== 'function') {
      throw new Error('Callback must be a function');
    }
    this.statusChangeCallback = callback;
  }

  getVideoElement() {
    return this.videoElement;
  }

  getCurrentGazeDirection() {
    if (!this.gazeDetector) return 'unknown';
    const stats = this.gazeDetector.getStats();
    return stats.currentDirection || 'unknown';
  }

  getCurrentFaceCount() {
    if (!this.faceDetector) return 0;

    return 1;
  }

  getStats() {
    const now = Date.now();
    const uptime = this.stats.startTime ? now - this.stats.startTime : 0;

    const stats = {
      ...this.stats,
      uptime: Math.round(uptime / 1000),
      isInitialized: this.isInitialized,
      isMonitoring: this.isMonitoring,
      cameraReady: this.cameraReady,
      averageDetectionTime: Math.round(this.stats.averageDetectionTime)
    };

    if (this.faceDetector) {
      stats.faceDetectorStats = this.faceDetector.getStats();
    }

    if (this.gazeDetector) {
      stats.gazeDetectorStats = this.gazeDetector.getStats();
    }

    return stats;
  }

  getViolations(filter = {}) {
    let filtered = [...this.violations];

    if (filter.type) {
      filtered = filtered.filter(v => v.type === filter.type);
    }

    if (filter.severity) {
      filtered = filtered.filter(v => v.severity === filter.severity);
    }

    if (filter.source) {
      filtered = filtered.filter(v => v.source === filter.source);
    }

    return filtered;
  }

  clearViolations() {
    this.violations = [];
    this.stats.totalViolations = 0;
    this.stats.faceViolations = 0;
    this.stats.gazeViolations = 0;

    this.log('Violations cleared');
  }

  updateDetectionTime(time) {
    const total = this.stats.totalDetections;
    const currentAvg = this.stats.averageDetectionTime;

    this.stats.averageDetectionTime = (
      (currentAvg * (total - 1) + time) / total
    );
  }

  handleError(message, error) {
    this.stats.errors++;

    const errorObj = {
      message,
      error: error?.message || error,
      timestamp: new Date()
    };

    this.log(`❌ ${message}: ${error?.message || error}`, 'error');

    if (this.options.onError) {
      this.options.onError(errorObj);
    }
  }

  cleanup() {
    this.log('Cleaning up AIMonitoringService...');

    this.stopMonitoring();

    if (this.faceDetector) {
      this.faceDetector.cleanup();
      this.faceDetector = null;
    }

    if (this.gazeDetector) {
      this.gazeDetector.cleanup();
      this.gazeDetector = null;
    }

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(track => track.stop());
      this.mediaStream = null;
    }

    if (this.videoElement) {
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }

    this.isInitialized = false;
    this.cameraReady = false;

    this.log('✅ Cleanup complete');
  }

  log(message, level = 'log') {
    if (!this.options.enableLogging && level === 'debug') return;

    const prefix = '[AIMonitoringService]';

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

export default AIMonitoringService;
