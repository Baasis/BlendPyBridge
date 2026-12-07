import * as path from 'path';
import * as vscode from 'vscode';

export async function resolveTarget(uri: vscode.Uri | undefined, root: boolean): Promise<string | undefined> {
    if (!uri || (uri.scheme !== 'file' && uri.scheme !== 'vscode-remote')) {
        return undefined;
    }

    if (!root) {
        if (uri.scheme === 'vscode-remote' && !vscode.workspace.getWorkspaceFolder(uri)) {
            return undefined;
        }
        return path.extname(uri.fsPath) === '.py' ? uri.fsPath : undefined;
    }

    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) {
        return undefined;
    }
    const init = vscode.Uri.joinPath(folder.uri, '__init__.py');
    try {
        const stat = await vscode.workspace.fs.stat(init);
        return (stat.type & vscode.FileType.File) ? init.fsPath : undefined;
    } catch {
        return undefined;
    }
}
