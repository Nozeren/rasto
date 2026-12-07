/** The confirmation window's only bridge: what to show, and the answer. */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('rastoConfirm', {
  request: () => ipcRenderer.invoke('confirm-request'),
  answer: (allow: boolean) => ipcRenderer.send('confirm-answer', allow === true),
});
