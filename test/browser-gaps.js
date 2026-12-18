// Chromium APIs the page script uses that jsdom lacks.
function fillBrowserGaps(window) {
  const observers = [];
  const hidden = [];
  window.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
  };
  window.HTMLElement.prototype.hidePopover = function () {
    hidden.push(this.id);
  };
  return {
    resize: () => {
      for (const observer of observers) observer.callback([], observer);
    },
    hidden,
  };
}

module.exports = { fillBrowserGaps };
