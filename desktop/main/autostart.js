// Starting together with Windows. Windows keeps the answer itself (the person can also change it in the Task Manager), so
// there is no copy of it in settings.json. Started this way, the application waits in the tray without a window.

const FLAG = "--autostart";

// Only for the installed program: a portable file lives in a temporary folder while it runs, and the entry would soon
// point nowhere.
function createAutostart({ app, installed }) {
  const entry = { path: process.execPath, args: [FLAG] };

  function describe() {
    if (!installed) return { available: false, on: false };

    const { openAtLogin, launchItems = [] } = app.getLoginItemSettings(entry);

    // Switched off in the Task Manager: the entry is there, but Windows skips it.
    return { available: true, on: openAtLogin && !launchItems.some(({ path, enabled }) => path === entry.path && !enabled) };
  }

  return {
    describe,
    set(on) {
      if (installed) app.setLoginItemSettings({ ...entry, openAtLogin: on, enabled: on });
      return describe();
    }
  };
}

module.exports = { FLAG, createAutostart };
