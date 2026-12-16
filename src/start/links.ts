/** The app's copy of this address is in `src-tauri/src/engine_host/link.rs`. */
export const NODE_INSTALLER_URL = "https://nodejs.org/dist/v24.24.0/node-v24.24.0-x64.msi";
/** `OpenJS.NodeJS.LTS` would install 26, which the engine does not support. */
export const WINGET_COMMAND = "winget install -e --id OpenJS.NodeJS.24";
