const { contextBridge, ipcRenderer } = require("electron");

// All the window gets: ask for an action by name and hear about events. Names and arguments are checked in the main
// process (ipc.js).
contextBridge.exposeInMainWorld("spark", {
  call: (name, args) => ipcRenderer.invoke("api", name, args),
  onEvent(listener) {
    ipcRenderer.on("event", (event, payload) => listener(payload));
  }
});
