import * as vscode from "vscode";

const METHOD_ICON_FILES: Record<string, string> = {
  GET: "get.svg",
  POST: "post.svg",
  PUT: "put.svg",
  PATCH: "patch.svg",
  DELETE: "delete.svg",
  HEAD: "head.svg",
  OPTIONS: "options.svg",
};

export function getMethodIconUri(
  extensionUri: vscode.Uri,
  method: string,
): vscode.Uri {
  const file = METHOD_ICON_FILES[method.toUpperCase()] ?? "custom.svg";
  return vscode.Uri.joinPath(extensionUri, "media", "icons", "methods", file);
}
