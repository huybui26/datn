class GazeDirectionDetector {
  constructor(options = {}) {

    this.options = {
      minDetectionConfidence: 0.75,
      minTrackingConfidence: 0.7,
      lookingAwayThreshold: 5000,
      violationCooldown: 10000,
      horizontalThreshold: 0.01,
      verticalThreshold: 0.008,
      maxNumFaces: 5,
      refineLandmarks: true,
      enableLogging: true,
      noFaceThreshold: 2000,
      multipleFaceCooldown: 5000,
      multipleFaceThreshold: 3000,
      minFaceSize: 0.15,
      maxFaceOverlap: 0.5,
      debugGaze: true,
      ...options
    };

    this.faceMesh = null;
    this.isInitialized = false;

    this.currentDirection = 'unknown';
    this.lookingAwayStartTime = null;
    this.lastCenterTime = Date.now();
    this.lastViolationTime = 0;
    this.isProcessing = false;

    this.currentFaceCount = 0;
    this.multipleFaceStartTime = null;
    this.noFaceStartTime = null;
    this.lastMultipleFaceViolation = 0;
    this.lastNoFaceViolation = 0;

    this.directionHistory = [];
    this.historySize = 5;

    this.stats = {
      totalFramesProcessed: 0,
      centerFrames: 0,
      leftFrames: 0,
      rightFrames: 0,
      upFrames: 0,
      downFrames: 0,
      noFaceFrames: 0,
      multipleFaceFrames: 0,
      singleFaceFrames: 0,
      violationsReported: 0,
      lookingAwayViolations: 0,
      multipleFaceViolations: 0,
      noFaceViolations: 0,
      averageProcessingTime: 0,
      directionChanges: 0
    };

    this.onViolationCallback = null;
    this.onDirectionChangeCallback = null;
    this.onStatusChangeCallback = null;

    this.onResults = this.onResults.bind(this);
  }

  async initialize() {
    if (this.isInitialized) {
      this.log('Already initialized');
      return;
    }

    try {
      this.log('Initializing MediaPipe Face Mesh...');
      const startTime = performance.now();

      await new Promise(resolve => setTimeout(resolve, 500));

      const { FaceMesh } = await import('@mediapipe/face_mesh');

      await new Promise(resolve => setTimeout(resolve, 300));

      let retryCount = 0;
      const maxRetries = 3;

      while (retryCount < maxRetries) {
        try {
          this.faceMesh = new FaceMesh({
            locateFile: (file) => {

              if (!file) {
                this.log('⚠️ locateFile called with undefined file', 'warn');
                return '';
              }

              const url = `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`;
              return url;
            }
          });

          break;

        } catch (initError) {
          retryCount++;

          const isFileSystemError = initError.message && (
            initError.message.includes('File exists') ||
            initError.message.includes('EEXIST') ||
            initError.message.includes('buffer') ||
            initError.message.includes('Cannot read properties')
          );

          if (isFileSystemError && retryCount < maxRetries) {
            this.log(`⚠️ MediaPipe initialization error (attempt ${retryCount}/${maxRetries}): ${initError.message}`, 'warn');
            this.log('Waiting before retry...', 'warn');

            await new Promise(resolve => setTimeout(resolve, 1000 * retryCount));
            continue;
          } else if (isFileSystemError && retryCount >= maxRetries) {

            this.log('⚠️ Max retries reached, attempting final initialization...', 'warn');

            await new Promise(resolve => setTimeout(resolve, 2000));

            try {
              this.faceMesh = new FaceMesh({
                locateFile: (file) => {
                  if (!file) return '';
                  return `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`;
                }
              });
              this.log('✅ Successfully created FaceMesh instance after retries');
              break;
            } catch (finalError) {
              this.log('⚠️ Final initialization attempt failed, but continuing anyway', 'warn');
              this.log(`Error: ${finalError.message}`, 'warn');

              this.isInitialized = true;
              return;
            }
          } else {

            throw initError;
          }
        }
      }

      if (this.faceMesh) {

        this.faceMesh.setOptions({
          maxNumFaces: this.options.maxNumFaces,
          refineLandmarks: this.options.refineLandmarks,
          minDetectionConfidence: this.options.minDetectionConfidence,
          minTrackingConfidence: this.options.minTrackingConfidence
        });

        this.faceMesh.onResults(this.onResults);

        this.isInitialized = true;

        const loadTime = (performance.now() - startTime).toFixed(2);
        this.log(`✅ Face Mesh initialized in ${loadTime}ms`);
      } else {
        throw new Error('Failed to create FaceMesh instance after all retries');
      }

    } catch (error) {

      const isRecoverableError = error.message && (
        error.message.includes('File exists') ||
        error.message.includes('EEXIST') ||
        error.message.includes('buffer') ||
        error.message.includes('Cannot read properties')
      );

      if (isRecoverableError) {
        this.log('⚠️ MediaPipe initialization error (non-critical), continuing...', 'warn');
        this.log(`Error details: ${error.message}`, 'warn');

        this.isInitialized = true;
        return;
      }

      console.error('❌ Failed to initialize Face Mesh:', error);
      throw new Error(`MediaPipe Face Mesh initialization failed: ${error.message}`);
    }
  }

  async detectGaze(videoElement) {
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

      await this.faceMesh.send({ image: videoElement });

      const processingTime = performance.now() - startTime;
      this.updateProcessingStats(processingTime);

    } catch (error) {
      console.error('Error during gaze detection:', error);
    } finally {
      this.isProcessing = false;
    }
  }

  onResults(results) {
    this.stats.totalFramesProcessed++;
    const now = Date.now();

    const validFaces = this.filterValidFaces(results.multiFaceLandmarks || []);
    const faceCount = validFaces.length;
    this.currentFaceCount = faceCount;

    this.log(`Detected ${faceCount} valid face(s)`, 'debug');

    if (faceCount === 0) {
      this.handleNoFace(now);
      return;
    }

    if (faceCount > 1) {

      if (this.multipleFaceStartTime === null) {
        this.multipleFaceStartTime = now;
        this.log(`Multiple faces detected, starting timer...`, 'debug');
      }

      this.handleMultipleFaces(faceCount, now, validFaces);

    } else {

      if (this.multipleFaceStartTime !== null) {
        this.log(`Single face restored, resetting multiple face timer`, 'debug');
        this.multipleFaceStartTime = null;
      }
    }

    this.stats.singleFaceFrames++;
    this.noFaceStartTime = null;

    const landmarks = this.getMainStudentFace(validFaces);

    const direction = this.calculateGazeDirection(landmarks);

    const smoothedDirection = this.smoothDirection(direction);

    this.updateDirectionStats(smoothedDirection);

    this.handleDirection(smoothedDirection, now);

    if (this.onStatusChangeCallback) {
      this.onStatusChangeCallback({
        direction: smoothedDirection,
        lookingAway: smoothedDirection !== 'center',
        duration: this.getLookingAwayDuration(now),
        faceCount: faceCount,
        timestamp: now
      });
    }
  }

  filterValidFaces(multiFaceLandmarks) {
    if (!multiFaceLandmarks || multiFaceLandmarks.length === 0) {
      return [];
    }

    const basicValidFaces = multiFaceLandmarks.filter(landmarks => {

      if (!landmarks || landmarks.length < 468) {
        this.log('Invalid landmarks: too few points', 'debug');
        return false;
      }

      const xs = landmarks.map(l => l.x);
      const ys = landmarks.map(l => l.y);

      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);

      const width = maxX - minX;
      const height = maxY - minY;
      const faceSize = Math.max(width, height);

      if (faceSize < this.options.minFaceSize) {
        this.log(`Face too small (${(faceSize * 100).toFixed(1)}%), filtering out`, 'debug');
        return false;
      }

      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;

      if (centerX < 0.02 || centerX > 0.98 || centerY < 0.02 || centerY > 0.98) {
        this.log(`Face at extreme edge (${(centerX * 100).toFixed(0)}%, ${(centerY * 100).toFixed(0)}%), filtering out`, 'debug');
        return false;
      }

      return true;
    });

    const validFaces = this.removeOverlappingFaces(basicValidFaces);

    this.log(`Filtered ${multiFaceLandmarks.length} faces → ${basicValidFaces.length} basic valid → ${validFaces.length} after overlap check`, 'debug');
    return validFaces;
  }

  removeOverlappingFaces(faces) {
    if (faces.length <= 1) {
      return faces;
    }

    const faceBoxes = faces.map(landmarks => {
      const xs = landmarks.map(l => l.x);
      const ys = landmarks.map(l => l.y);

      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);

      const width = maxX - minX;
      const height = maxY - minY;
      const area = width * height;

      return {
        landmarks,
        minX, maxX, minY, maxY,
        width, height, area
      };
    });

    faceBoxes.sort((a, b) => b.area - a.area);

    const validFaces = [];

    for (let i = 0; i < faceBoxes.length; i++) {
      const current = faceBoxes[i];
      let isOverlapping = false;

      for (const accepted of validFaces) {
        const overlap = this.calculateOverlap(current, accepted);

        if (overlap > this.options.maxFaceOverlap) {
          isOverlapping = true;
          this.log(`Face ${i} overlaps ${overlap.toFixed(1)}% with larger face, filtering out`, 'debug');
          break;
        }
      }

      if (!isOverlapping) {
        validFaces.push(current);
      }
    }

    return validFaces.map(box => box.landmarks);
  }

  calculateOverlap(box1, box2) {

    const intersectionMinX = Math.max(box1.minX, box2.minX);
    const intersectionMaxX = Math.min(box1.maxX, box2.maxX);
    const intersectionMinY = Math.max(box1.minY, box2.minY);
    const intersectionMaxY = Math.min(box1.maxY, box2.maxY);

    if (intersectionMinX >= intersectionMaxX || intersectionMinY >= intersectionMaxY) {
      return 0;
    }

    const intersectionWidth = intersectionMaxX - intersectionMinX;
    const intersectionHeight = intersectionMaxY - intersectionMinY;
    const intersectionArea = intersectionWidth * intersectionHeight;

    const unionArea = box1.area + box2.area - intersectionArea;

    const smallerArea = Math.min(box1.area, box2.area);
    return intersectionArea / smallerArea;
  }

  getMainStudentFace(multiFaceLandmarks) {
    if (multiFaceLandmarks.length === 1) {
      return multiFaceLandmarks[0];
    }

    const faceSizes = multiFaceLandmarks.map(landmarks => {
      const leftEyeCorner = landmarks[33];
      const rightEyeCorner = landmarks[263];

      const dx = rightEyeCorner.x - leftEyeCorner.x;
      const dy = rightEyeCorner.y - leftEyeCorner.y;

      return Math.sqrt(dx * dx + dy * dy);
    });

    let maxSizeIndex = 0;
    let maxSize = faceSizes[0];

    for (let i = 1; i < faceSizes.length; i++) {
      if (faceSizes[i] > maxSize) {
        maxSize = faceSizes[i];
        maxSizeIndex = i;
      }
    }

    return multiFaceLandmarks[maxSizeIndex];
  }

  handleMultipleFaces(faceCount, now, validFaces) {
    this.stats.multipleFaceFrames++;

    if (this.multipleFaceStartTime === null) {
      this.multipleFaceStartTime = now;
      return;
    }

    const duration = now - this.multipleFaceStartTime;

    if (duration >= this.options.multipleFaceThreshold) {

    const timeSinceLastViolation = now - this.lastMultipleFaceViolation;

    if (timeSinceLastViolation >= this.options.multipleFaceCooldown) {

      this.reportViolation({
        type: 'multiple_people_detected',
        description: `Phát hiện ${faceCount} người trong khung hình`,
        evidence: {
          faceCount: faceCount,
          maxAllowed: 1,
            duration: Math.round(duration / 1000),
            threshold: Math.round(this.options.multipleFaceThreshold / 1000),
          timestamp: new Date().toISOString(),
          message: 'Chỉ được phép có 1 sinh viên trong khung hình'
        }
      });

      this.lastMultipleFaceViolation = now;
      this.stats.multipleFaceViolations++;
      this.stats.violationsReported++;

        this.multipleFaceStartTime = now;

        this.log(`🚨 Multiple faces detected: ${faceCount} people (duration: ${Math.round(duration / 1000)}s)`, 'error');
      } else {
        const remaining = Math.round((this.options.multipleFaceCooldown - timeSinceLastViolation) / 1000);
        this.log(`⏳ Multiple face violation cooldown active (${remaining}s remaining)`, 'debug');
      }
    } else {
      const remaining = Math.round((this.options.multipleFaceThreshold - duration) / 1000);
      this.log(`⏱️ Multiple faces for ${Math.round(duration / 1000)}s (${remaining}s until violation)`, 'debug');
    }
  }

  calculateGazeDirection(landmarks) {

    if (!landmarks[468] || !landmarks[473]) {
      this.log('⚠️ Iris landmarks not found! refineLandmarks may not be enabled', 'warn');
      return 'center';
    }

    const leftIris = landmarks[468];
    const rightIris = landmarks[473];
    const leftEye = landmarks[33];
    const rightEye = landmarks[263];

    if (!leftEye || !rightEye) {
      this.log('⚠️ Eye landmarks not found!', 'warn');
      return 'center';
    }

    const irisX = (leftIris.x + rightIris.x) / 2;
    const irisY = (leftIris.y + rightIris.y) / 2;

    const eyeCenterX = (leftEye.x + rightEye.x) / 2;
    const eyeCenterY = (leftEye.y + rightEye.y) / 2;

    const gazeX = irisX - eyeCenterX;
    const gazeY = irisY - eyeCenterY;

    if (this.options.debugGaze) {
      this.log(`Gaze: X=${gazeX.toFixed(4)}, Y=${gazeY.toFixed(4)} | Thresholds: H=${this.options.horizontalThreshold}, V=${this.options.verticalThreshold}`, 'debug');
    }

    const horizontalThreshold = this.options.horizontalThreshold;
    const verticalThreshold = this.options.verticalThreshold;

    let direction = 'center';

    if (Math.abs(gazeY) > verticalThreshold) {
      direction = gazeY > 0 ? 'down' : 'up';
      if (this.options.debugGaze) {
        this.log(`→ Direction: ${direction.toUpperCase()} (|gazeY|=${Math.abs(gazeY).toFixed(4)} > ${verticalThreshold})`, 'debug');
      }
    }

    else if (Math.abs(gazeX) > horizontalThreshold) {
      direction = gazeX > 0 ? 'left' : 'right';
      if (this.options.debugGaze) {
        this.log(`→ Direction: ${direction.toUpperCase()} (|gazeX|=${Math.abs(gazeX).toFixed(4)} > ${horizontalThreshold})`, 'debug');
      }
    } else {
      if (this.options.debugGaze) {
        this.log(`→ Direction: CENTER (below thresholds)`, 'debug');
      }
    }

    return direction;
  }

  smoothDirection(direction) {

    this.directionHistory.push(direction);

    if (this.directionHistory.length > this.historySize) {
      this.directionHistory.shift();
    }

    if (this.directionHistory.length < 3) {
      return direction;
    }

    const counts = {};
    this.directionHistory.forEach(dir => {
      counts[dir] = (counts[dir] || 0) + 1;
    });

    let maxCount = 0;
    let mostCommon = direction;

    Object.keys(counts).forEach(dir => {
      if (counts[dir] > maxCount) {
        maxCount = counts[dir];
        mostCommon = dir;
      }
    });

    return mostCommon;
  }

  handleDirection(direction, now) {
    const previousDirection = this.currentDirection;

    if (direction !== previousDirection && previousDirection !== 'unknown') {
      this.stats.directionChanges++;

      if (this.onDirectionChangeCallback) {
        this.onDirectionChangeCallback({
          from: previousDirection,
          to: direction,
          timestamp: now
        });
      }
    }

    this.currentDirection = direction;

    if (direction === 'center') {
      this.handleLookingAtCenter(now);
    } else {
      this.handleLookingAway(direction, now);
    }
  }

  handleLookingAtCenter(now) {

    this.lookingAwayStartTime = null;
    this.lastCenterTime = now;

    this.log('👁️ Looking at center', 'debug');
  }

  handleLookingAway(direction, now) {

    if (!this.lookingAwayStartTime) {
      this.lookingAwayStartTime = now;
      this.log(`👀 Started looking ${direction}`, 'debug');
    }

    const duration = now - this.lookingAwayStartTime;

    if (duration >= this.options.lookingAwayThreshold) {

      const timeSinceLastViolation = now - this.lastViolationTime;

      if (timeSinceLastViolation >= this.options.violationCooldown) {

        this.reportViolation({
          type: 'looking_away',
          description: this.getViolationDescription(direction),
          evidence: {
            direction: direction,
            duration: Math.round(duration / 1000),
            threshold: Math.round(this.options.lookingAwayThreshold / 1000),
            directionVietnamese: this.getDirectionVietnamese(direction),
            timestamp: new Date().toISOString()
          }
        });

        this.lastViolationTime = now;
        this.stats.lookingAwayViolations++;
        this.stats.violationsReported++;

        this.lookingAwayStartTime = now;
      } else {
        const remaining = Math.round((this.options.violationCooldown - timeSinceLastViolation) / 1000);
        this.log(`⏳ Violation cooldown active (${remaining}s remaining)`, 'debug');
      }
    } else {
      const remaining = Math.round((this.options.lookingAwayThreshold - duration) / 1000);
      this.log(`⏱️ Looking ${direction} for ${Math.round(duration / 1000)}s (${remaining}s until violation)`, 'debug');
    }
  }

  handleNoFace(now) {
    this.stats.noFaceFrames++;

    this.lookingAwayStartTime = null;
    this.currentDirection = 'unknown';

    if (!this.noFaceStartTime) {
      this.noFaceStartTime = now;
      this.log('⚠️ No face detected - timer started', 'warn');
    }

    const duration = now - this.noFaceStartTime;

    if (duration >= this.options.noFaceThreshold) {
      const timeSinceLastViolation = now - this.lastNoFaceViolation;

      if (timeSinceLastViolation >= this.options.violationCooldown) {

        this.reportViolation({
          type: 'face_not_detected',
          description: 'Không phát hiện khuôn mặt sinh viên',
          evidence: {
            duration: Math.round(duration / 1000),
            threshold: Math.round(this.options.noFaceThreshold / 1000),
            timestamp: new Date().toISOString(),
            message: 'Sinh viên cần ở trong khung hình'
          }
        });

        this.lastNoFaceViolation = now;
        this.stats.noFaceViolations++;
        this.stats.violationsReported++;

        this.noFaceStartTime = now;
      }
    }
  }

  getLookingAwayDuration(now) {
    if (!this.lookingAwayStartTime) {
      return 0;
    }
    return now - this.lookingAwayStartTime;
  }

  getDirectionVietnamese(direction) {
    const map = {
      'left': 'trái',
      'right': 'phải',
      'up': 'trên',
      'down': 'dưới',
      'center': 'trung tâm',
      'unknown': 'không xác định'
    };
    return map[direction] || direction;
  }

  getViolationDescription(direction) {
    const descriptions = {
      'left': 'Sinh viên nhìn sang trái quá lâu',
      'right': 'Sinh viên nhìn sang phải quá lâu',
      'up': 'Sinh viên nhìn lên trên quá lâu',
      'down': 'Sinh viên nhìn xuống dưới quá lâu',
      'center': 'Sinh viên đang trong vùng nhìn hợp lệ',
      'unknown': 'Hướng nhìn không xác định'
    };
    return descriptions[direction] || `Sinh viên nhìn ${direction} quá lâu`;
  }

  updateDirectionStats(direction) {
    switch (direction) {
      case 'center':
        this.stats.centerFrames++;
        break;
      case 'left':
        this.stats.leftFrames++;
        break;
      case 'right':
        this.stats.rightFrames++;
        break;
      case 'up':
        this.stats.upFrames++;
        break;
      case 'down':
        this.stats.downFrames++;
        break;
    }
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

  setDirectionChangeCallback(callback) {
    if (typeof callback !== 'function') {
      throw new Error('Callback must be a function');
    }
    this.onDirectionChangeCallback = callback;
  }

  setStatusChangeCallback(callback) {
    if (typeof callback !== 'function') {
      throw new Error('Callback must be a function');
    }
    this.onStatusChangeCallback = callback;
  }

  getStats() {
    const total = this.stats.totalFramesProcessed;

    return {
      ...this.stats,
      currentDirection: this.currentDirection,
      currentFaceCount: this.currentFaceCount,
      isLookingAway: this.currentDirection !== 'center' && this.currentDirection !== 'unknown',
      lookingAwayDuration: this.getLookingAwayDuration(Date.now()),
      isInitialized: this.isInitialized,
      isProcessing: this.isProcessing,
      lookingAwayTimerActive: this.lookingAwayStartTime !== null,
      noFaceTimerActive: this.noFaceStartTime !== null,
      averageProcessingTime: Math.round(this.stats.averageProcessingTime),

      centerPercentage: total > 0 ? (this.stats.centerFrames / total * 100).toFixed(1) : 0,
      leftPercentage: total > 0 ? (this.stats.leftFrames / total * 100).toFixed(1) : 0,
      rightPercentage: total > 0 ? (this.stats.rightFrames / total * 100).toFixed(1) : 0,
      upPercentage: total > 0 ? (this.stats.upFrames / total * 100).toFixed(1) : 0,
      downPercentage: total > 0 ? (this.stats.downFrames / total * 100).toFixed(1) : 0,
      multipleFacePercentage: total > 0 ? (this.stats.multipleFaceFrames / total * 100).toFixed(1) : 0,
      noFacePercentage: total > 0 ? (this.stats.noFaceFrames / total * 100).toFixed(1) : 0
    };
  }

  resetStats() {
    this.stats = {
      totalFramesProcessed: 0,
      centerFrames: 0,
      leftFrames: 0,
      rightFrames: 0,
      upFrames: 0,
      downFrames: 0,
      noFaceFrames: 0,
      multipleFaceFrames: 0,
      singleFaceFrames: 0,
      violationsReported: 0,
      lookingAwayViolations: 0,
      multipleFaceViolations: 0,
      noFaceViolations: 0,
      averageProcessingTime: 0,
      directionChanges: 0
    };

    this.directionHistory = [];
    this.log('Statistics reset');
  }

  async cleanup() {
    try {

      this.isProcessing = false;

      if (this.faceMesh) {
        try {

          this.faceMesh.close();

          await new Promise(resolve => setTimeout(resolve, 100));
        } catch (closeError) {

          this.log('Warning during FaceMesh cleanup: ' + closeError.message, 'warn');
        }
        this.faceMesh = null;
      }

      this.isInitialized = false;
      this.lookingAwayStartTime = null;
      this.multipleFaceStartTime = null;
      this.noFaceStartTime = null;
      this.currentDirection = 'unknown';
      this.currentFaceCount = 0;
      this.directionHistory = [];

      this.log('✅ Detector cleaned up');
    } catch (error) {
      console.error('Error during cleanup:', error);

      this.isInitialized = false;
      this.faceMesh = null;
    }
  }

  log(message, level = 'log') {
    if (!this.options.enableLogging && level === 'debug') return;

    const prefix = '[GazeDirectionDetector]';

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

export default GazeDirectionDetector;
