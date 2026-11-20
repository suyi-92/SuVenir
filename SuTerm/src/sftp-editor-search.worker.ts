import { searchEditorText, type EditorSearchRequest } from "./sftp-editor-search";

self.onmessage = (event: MessageEvent<EditorSearchRequest>) => {
  try { self.postMessage({ result: searchEditorText(event.data) }); }
  catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
