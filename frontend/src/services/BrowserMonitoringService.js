class BrowserMonitoringService {
  constructor() {
    this.violations = [];
    this.isMonitoring = false;
    this.isFullscreen = false;
    this.tabSwitchCount = 0;
    this.settings = {};
    this.callbacks = {
      onViolation: null,
      onTabSwitch: null,
      onFullscreenExit: null
    };

    this.lastCopiedText = null;
    this.lastCopiedFromInternal = false;
    this.lastCopyTimestamp = null;
    this.copyExpiryTime = 60000;

    this.handleTabSwitch = this.handleTabSwitch.bind(this);
    this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
    this.handleFullscreenChange = this.handleFullscreenChange.bind(this);
    this.handleContextMenu = this.handleContextMenu.bind(this);
    this.handleKeyDown = this.handleKeyDown.bind(this);
    this.handlePaste = this.handlePaste.bind(this);
    this.handleCopy = this.handleCopy.bind(this);
    this.handleBeforeUnload = this.handleBeforeUnload.bind(this);

    this.stats = {
      tabSwitches: 0,
      copyAttempts: 0,
      pasteAttempts: 0,
      internalPastes: 0,
      externalPastes: 0,
      rightClicks: 0,
      devToolsAttempts: 0,
      fullscreenExits: 0
    };
  }

  startMonitoring(settings = {}) {
    if (this.isMonitoring) {
      console.warn('BrowserMonitoringService already monitoring');
      return;
    }

    this.settings = {

      detectTabSwitch: true,
      detectFullscreenExit: true,
      detectCopyPaste: true,
      detectRightClick: true,
      detectDevTools: true,
      requireFullScreen: true,
      preventContextMenu: true,
      preventCopyPaste: true,
      ...settings
    };

    if (this.settings.detectTabSwitch) {
      window.addEventListener('blur', this.handleTabSwitch);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }

    if (this.settings.detectFullscreenExit || this.settings.requireFullScreen) {
      document.addEventListener('fullscreenchange', this.handleFullscreenChange);
      document.addEventListener('webkitfullscreenchange', this.handleFullscreenChange);
      document.addEventListener('mozfullscreenchange', this.handleFullscreenChange);
      document.addEventListener('MSFullscreenChange', this.handleFullscreenChange);
    }

    if (this.settings.detectRightClick) {
      document.addEventListener('contextmenu', this.handleContextMenu);
    }

    if (this.settings.detectCopyPaste || this.settings.detectDevTools) {
      document.addEventListener('keydown', this.handleKeyDown);
    }

    if (this.settings.detectCopyPaste) {
      document.addEventListener('paste', this.handlePaste);
      document.addEventListener('copy', this.handleCopy);
      document.addEventListener('cut', this.handleCopy);
    }

    window.addEventListener('beforeunload', this.handleBeforeUnload);

    this.isMonitoring = true;
    console.log('✅ BrowserMonitoringService started');

  }

  handleTabSwitch() {
    this.tabSwitchCount++;
    this.stats.tabSwitches++;

    this.reportViolation({
      type: 'tab_switch',
      description: `Sinh viên đã chuyển tab/cửa sổ (lần ${this.tabSwitchCount})`,
      timestamp: new Date()
    });

    if (this.callbacks.onTabSwitch) {
      this.callbacks.onTabSwitch(this.tabSwitchCount);
    }
  }

  handleVisibilityChange() {
    if (document.hidden) {
      this.stats.tabSwitches++;

      this.reportViolation({
        type: 'tab_hidden',
        description: 'Tab bị ẩn hoặc minimize',
        timestamp: new Date()
      });
    }
  }

  handleFullscreenChange() {
    const isFullscreen = !!(
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement
    );

    this.isFullscreen = isFullscreen;

    if (!isFullscreen) {
      this.stats.fullscreenExits++;

      this.reportViolation({
        type: 'fullscreen_exit',
        description: 'Sinh viên thoát chế độ toàn màn hình',
        timestamp: new Date()
      });

      if (this.callbacks.onFullscreenExit) {
        this.callbacks.onFullscreenExit();
      }

    }
  }

  handleContextMenu(e) {
    this.stats.rightClicks++;

    this.reportViolation({
      type: 'right_click',
      description: 'Sinh viên click chuột phải',
      timestamp: new Date()
    });

    if (this.settings.preventContextMenu) {
      e.preventDefault();
    }
  }

  handleKeyDown(e) {
    const key = e.key.toLowerCase();
    const ctrlOrCmd = e.ctrlKey || e.metaKey;

    if (ctrlOrCmd && key === 'a') {
      this.reportViolation({
        type: 'keyboard_shortcut',
        description: `Phát hiện phím tắt: ${e.ctrlKey ? 'Ctrl' : 'Cmd'}+A (Select All)`,
        timestamp: new Date()
      });

    }

    if (key === 'f12') {
      this.stats.devToolsAttempts++;

      this.reportViolation({
        type: 'devtools_attempt',
        description: 'Cố gắng mở Developer Tools (F12)',
        timestamp: new Date()
      });

      e.preventDefault();
    }

    const isDevToolsShortcut =
      (e.ctrlKey && e.shiftKey) ||
      (e.metaKey && e.altKey);

    if (isDevToolsShortcut && ['i', 'j', 'c'].includes(key)) {
      this.stats.devToolsAttempts++;

      const modifierKey = e.metaKey ? 'Cmd+Option' : 'Ctrl+Shift';

      this.reportViolation({
        type: 'devtools_attempt',
        description: `Cố gắng mở Developer Tools (${modifierKey}+${key.toUpperCase()})`,
        timestamp: new Date()
      });

      e.preventDefault();
    }

    if (ctrlOrCmd && key === 'u') {
      this.reportViolation({
        type: 'devtools_attempt',
        description: 'Cố gắng xem mã nguồn trang (Ctrl+U)',
        timestamp: new Date()
      });

      e.preventDefault();
    }
  }

  handlePaste(e) {
    try {
      const pastedText = e.clipboardData.getData('text');

      if (!pastedText || pastedText.length === 0) {
        return;
      }

      this.stats.pasteAttempts++;

      const isInternalPaste = this.isInternalCopy(pastedText);

      if (isInternalPaste) {

        this.stats.internalPastes++;

        console.log(`✅ Internal paste detected (${pastedText.length} chars) - ALLOWED`);

        this.resetCopyTracking();

        return;
      }

      this.stats.externalPastes++;

      let description = `Paste từ nguồn ngoài (${pastedText.length} ký tự)`;

      if (pastedText.length > 500) {

        description = `Paste nội dung LỚN từ nguồn ngoài (${pastedText.length} ký tự) - Nghi ngờ sao chép từ tài liệu`;
      } else if (pastedText.length > 100) {
        description = `Paste nội dung từ nguồn ngoài (${pastedText.length} ký tự)`;
      }

      this.reportViolation({
        type: 'paste_detected',
        description: description,
        timestamp: new Date(),
        evidence: {
          length: pastedText.length,
          preview: pastedText.substring(0, 100) + (pastedText.length > 100 ? '...' : ''),
          source: 'external'
        }
      });

      console.warn(`⚠️ External paste detected (${pastedText.length} chars) - VIOLATION REPORTED`);

      if (this.settings.preventCopyPaste) {
        e.preventDefault();
        console.log('🚫 External paste BLOCKED by preventCopyPaste setting');
      }
    } catch (error) {
      console.error('Error handling paste:', error);
    }
  }

  handleCopy(e) {
    try {
      this.stats.copyAttempts++;

      const isCut = e.type === 'cut';

      const selection = window.getSelection();
      const copiedText = selection ? selection.toString() : '';

      this.lastCopiedText = copiedText;
      this.lastCopiedFromInternal = true;
      this.lastCopyTimestamp = Date.now();

      console.log(`📋 ${isCut ? 'Cut' : 'Copy'} detected: ${copiedText.length} chars (tracked as internal)`);

      if (copiedText.length > 500) {
        this.reportViolation({
          type: isCut ? 'cut_detected' : 'copy_detected',
          description: `${isCut ? 'Cut' : 'Copy'} nội dung lớn (${copiedText.length} ký tự)`,
          timestamp: new Date(),
          evidence: {
            length: copiedText.length,
            preview: copiedText.substring(0, 100) + '...'
          }
        });
      }

      if (this.settings.preventCopyPaste && copiedText.length > 500) {

        e.preventDefault();
        console.log('🚫 Large copy BLOCKED by preventCopyPaste setting');
      }
    } catch (error) {
      console.error('Error handling copy:', error);
    }
  }

  handleBeforeUnload(e) {
    if (this.isMonitoring) {
      const message = 'Bạn đang làm bài thi. Bạn có chắc muốn rời khỏi trang?';
      e.preventDefault();
      e.returnValue = message;
      return message;
    }
  }

  async requestFullscreen() {
    const elem = document.documentElement;

    try {
      if (elem.requestFullscreen) {
        await elem.requestFullscreen();
      } else if (elem.webkitRequestFullscreen) {
        await elem.webkitRequestFullscreen();
      } else if (elem.mozRequestFullScreen) {
        await elem.mozRequestFullScreen();
      } else if (elem.msRequestFullscreen) {
        await elem.msRequestFullscreen();
      }

      console.log('✅ Entered fullscreen');
    } catch (error) {
      console.warn('⚠️ Could not enter fullscreen:', error.message);

    }
  }

  exitFullscreen() {
    try {
      if (document.exitFullscreen) {
        document.exitFullscreen();
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      } else if (document.mozCancelFullScreen) {
        document.mozCancelFullScreen();
      } else if (document.msExitFullscreen) {
        document.msExitFullscreen();
      }

      console.log('Exited fullscreen');
    } catch (error) {
      console.error('Error exiting fullscreen:', error);
    }
  }

  isInternalCopy(pastedText) {

    if (!this.lastCopiedText || !this.lastCopiedFromInternal) {
      return false;
    }

    const now = Date.now();
    const copyAge = now - (this.lastCopyTimestamp || 0);

    if (copyAge > this.copyExpiryTime) {
      console.log('⏰ Copy tracking expired (>60s), treating as external');
      return false;
    }

    const normalizedCopy = this.normalizeText(this.lastCopiedText);
    const normalizedPaste = this.normalizeText(pastedText);

    if (normalizedCopy === normalizedPaste) {
      return true;
    }

    if (normalizedCopy.includes(normalizedPaste) || normalizedPaste.includes(normalizedCopy)) {
      return true;
    }

    const similarity = this.calculateTextSimilarity(normalizedCopy, normalizedPaste);

    if (similarity > 0.9) {
      console.log(`📊 Text similarity: ${(similarity * 100).toFixed(1)}% - treating as internal`);
      return true;
    }

    return false;
  }

  normalizeText(text) {
    if (!text) return '';

    return text
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/\n+/g, '\n');
  }

  calculateTextSimilarity(text1, text2) {
    if (text1 === text2) return 1;
    if (!text1 || !text2) return 0;

    const len1 = text1.length;
    const len2 = text2.length;
    const maxLen = Math.max(len1, len2);

    if (maxLen === 0) return 1;

    if (maxLen > 1000) {

      const sampleSize = Math.min(500, maxLen);
      let matches = 0;

      for (let i = 0; i < sampleSize; i++) {
        const idx = Math.floor((i / sampleSize) * len1);
        const idx2 = Math.floor((i / sampleSize) * len2);

        if (text1[idx] === text2[idx2]) {
          matches++;
        }
      }

      return matches / sampleSize;
    }

    const distance = this.levenshteinDistance(text1, text2);
    return 1 - (distance / maxLen);
  }

  levenshteinDistance(str1, str2) {
    const len1 = str1.length;
    const len2 = str2.length;
    const matrix = [];

    for (let i = 0; i <= len1; i++) {
      matrix[i] = [i];
    }

    for (let j = 0; j <= len2; j++) {
      matrix[0][j] = j;
    }

    for (let i = 1; i <= len1; i++) {
      for (let j = 1; j <= len2; j++) {
        const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;

        matrix[i][j] = Math.min(
          matrix[i - 1][j] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j - 1] + cost
        );
      }
    }

    return matrix[len1][len2];
  }

  resetCopyTracking() {
    this.lastCopiedText = null;
    this.lastCopiedFromInternal = false;
    this.lastCopyTimestamp = null;
  }

  reportViolation(violation) {
    this.violations.push(violation);

    if (this.callbacks.onViolation) {
      this.callbacks.onViolation(violation);
    }

    console.log(`🚨 Browser violation: ${violation.type} (${violation.severity})`);
  }

  setCallbacks(callbacks) {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  getViolations() {
    return this.violations;
  }

  getStats() {
    return {
      ...this.stats,
      totalViolations: this.violations.length,
      isFullscreen: this.isFullscreen,
      isMonitoring: this.isMonitoring
    };
  }

  clearViolations() {
    this.violations = [];
    this.tabSwitchCount = 0;
  }

  updateSettings(newSettings) {
    this.settings = { ...this.settings, ...newSettings };
    console.log('Browser monitoring settings updated:', this.settings);
  }

  stopMonitoring() {
    if (!this.isMonitoring) {
      return;
    }

    window.removeEventListener('blur', this.handleTabSwitch);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('mozfullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('MSFullscreenChange', this.handleFullscreenChange);
    document.removeEventListener('contextmenu', this.handleContextMenu);
    document.removeEventListener('keydown', this.handleKeyDown);
    document.removeEventListener('paste', this.handlePaste);
    document.removeEventListener('copy', this.handleCopy);
    document.removeEventListener('cut', this.handleCopy);
    window.removeEventListener('beforeunload', this.handleBeforeUnload);

    if (this.isFullscreen) {
      this.exitFullscreen();
    }

    this.isMonitoring = false;
    console.log('✅ BrowserMonitoringService stopped');
  }

  cleanup() {
    this.stopMonitoring();
    this.violations = [];

    this.resetCopyTracking();

    this.stats = {
      tabSwitches: 0,
      copyAttempts: 0,
      pasteAttempts: 0,
      internalPastes: 0,
      externalPastes: 0,
      rightClicks: 0,
      devToolsAttempts: 0,
      fullscreenExits: 0
    };

    console.log('✅ BrowserMonitoringService cleaned up');
  }
}

export default BrowserMonitoringService;
