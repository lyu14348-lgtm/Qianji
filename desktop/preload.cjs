const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld(
  "threeBodyDesktop",
  Object.freeze({
    action: (action) => ipcRenderer.invoke("three-body:window", action),
    state: () => ipcRenderer.invoke("three-body:window", "state"),
    unread: (count) => ipcRenderer.invoke("three-body:unread", count),
    notifyDirect: (channelId, language) =>
      ipcRenderer.invoke("three-body:direct-alert", channelId, language),
    dismissDirect: (channelId) =>
      ipcRenderer.invoke("three-body:direct-dismiss", channelId),
    onDirectOpen: (callback) => {
      const handler = (_event, channelId) => callback(channelId);
      ipcRenderer.on("three-body:direct-open", handler);
      return () =>
        ipcRenderer.removeListener("three-body:direct-open", handler);
    },
    inspectProviders: () => ipcRenderer.invoke("three-body:providers"),
    pickDirectory: (channelId) =>
      ipcRenderer.invoke("three-body:pick-directory", channelId),
    chat: (job) => ipcRenderer.invoke("three-body:chat", job),
    deskShare: (action, input) =>
      ipcRenderer.invoke("three-body:desk-share", action, input),
    accountVault: (action, input) =>
      ipcRenderer.invoke("three-body:account-vault", action, input),
    workThread: (action, input) =>
      ipcRenderer.invoke("three-body:work-thread", action, input),
    onChatRead: (callback) => {
      const handler = (_event, notice) => callback(notice);
      ipcRenderer.on("three-body:chat-read", handler);
      return () => ipcRenderer.removeListener("three-body:chat-read", handler);
    },
    device: () => ipcRenderer.invoke("three-body:device"),
    connection: () => ipcRenderer.invoke("three-body:connection"),
    saveConnection: (url) => ipcRenderer.invoke("three-body:connection", url),
  }),
);
