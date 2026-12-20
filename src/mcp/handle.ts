/** O que cada ferramenta do MCP faz. Usa a mesma api e a mesma store das telas. */
import { undoLast, type Handler } from "./bridge";
import { helmTools } from "./helm";
import { monitorTools } from "./monitor";
import { resourceTools } from "./resources";
import { settingsTools } from "./settings";
import { terminalTools } from "./terminals";

export const handlers: Record<string, Handler> = { ...settingsTools, ...resourceTools, ...terminalTools, ...helmTools, ...monitorTools, undo: undoLast };
