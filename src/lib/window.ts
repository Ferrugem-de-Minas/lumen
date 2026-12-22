import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/** The first window: the only one that hosts the terminal tools and shows the monitor alerts. */
export const isMainWindow = () => getCurrentWebviewWindow().label === "main";
