const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async function () {
    const extension = vscode.extensions.getExtension('BaasiS.blendpybridge');
    assert.ok(extension);
    assert.equal(path.relative(extension.extensionPath, path.resolve(__dirname, '..')), '');
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const { command } of extension.packageJSON.contributes.commands) {
        assert.ok(commands.includes(command), command);
    }

    // Меняем состав папок только в тестовом workspace, созданном нашим запускателем.
    const fixture = process.env.BLENDPYBRIDGE_TEST_WORKSPACE;
    if (!fixture) { return; }
    assert.equal(path.relative(vscode.workspace.workspaceFile.fsPath, fixture), '');
    const roots = vscode.workspace.workspaceFolders;
    assert.equal(roots.length, 2);
    const nested = vscode.Uri.joinPath(roots[1].uri, '__init__.py');
    assert.equal(vscode.workspace.getWorkspaceFolder(nested).uri.fsPath, roots[1].uri.fsPath);

    const extra = vscode.Uri.file(path.join(path.dirname(fixture), 'another'));
    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            listener.dispose();
            reject(new Error('VS Code did not report the added workspace folder'));
        }, 10000);
        const listener = vscode.workspace.onDidChangeWorkspaceFolders(event => {
            if (event.added.some(folder => folder.uri.fsPath === extra.fsPath)) {
                clearTimeout(timeout);
                listener.dispose();
                resolve();
            }
        });
        assert.ok(vscode.workspace.updateWorkspaceFolders(roots.length, 0, { uri: extra }));
    });
    assert.equal(vscode.workspace.workspaceFolders.length, 3);
    assert.ok(extension.isActive);
    console.log('BlendPyBridge: команды зарегистрированы, вложенный корень выбран, третья папка добавлена.');
};
