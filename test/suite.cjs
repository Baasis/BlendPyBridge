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
    const { blenderPath, migrateBlenderPath, saveBlenderPath } = require('../out/blenderPath');
    const saved = new Map([['pathExecBlender', 'previous-path']]);
    const legacy = { globalState: {
        get: key => saved.get(key),
        update: async (key, value) => saved.set(key, value)
    } };
    const config = vscode.workspace.getConfiguration('blendpybridge');
    const originalPath = config.inspect('blenderPath').globalValue;
    try {
        await saveBlenderPath(undefined);
        await migrateBlenderPath(legacy);
        assert.equal(blenderPath(legacy), 'previous-path');
        assert.equal(saved.get('pathExecBlender'), undefined);
        await saveBlenderPath('manually-configured');
        saved.set('pathExecBlender', 'older-path');
        await migrateBlenderPath(legacy);
        assert.equal(blenderPath(legacy), 'manually-configured');
        await saveBlenderPath(undefined);
        await migrateBlenderPath(legacy);
        assert.equal(blenderPath(legacy), '');
    } finally {
        await saveBlenderPath(originalPath);
    }
    const roots = vscode.workspace.workspaceFolders;
    assert.equal(roots.length, 2);
    const nested = vscode.Uri.joinPath(roots[1].uri, '__init__.py');
    const { resolveTarget } = require('../out/target');
    const externalFolder = vscode.Uri.file(path.join(path.dirname(fixture), 'external addon'));
    await vscode.workspace.fs.createDirectory(externalFolder);
    const externalInit = vscode.Uri.joinPath(externalFolder, '__init__.py');
    const externalScript = vscode.Uri.joinPath(externalFolder, 'example.py');
    const nestedText = vscode.Uri.joinPath(roots[1].uri, 'notes.txt');
    for (const uri of [nested, nestedText, externalInit, externalScript]) {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(''));
    }
    for (const uri of [externalInit, externalScript]) {
        const editor = await vscode.window.showTextDocument(uri);
        assert.equal(await resolveTarget(editor.document.uri, false), uri.fsPath);
        assert.equal(await resolveTarget(editor.document.uri, true), undefined);
    }
    assert.equal(await resolveTarget(nested, false), nested.fsPath);
    assert.equal(await resolveTarget(nestedText, true), nested.fsPath);
    assert.equal(await resolveTarget(nestedText, false), undefined);
    assert.equal(await resolveTarget(vscode.Uri.joinPath(roots[0].uri, 'main.py'), true), undefined);
    assert.equal(await resolveTarget(vscode.Uri.parse('untitled:example.py'), false), undefined);
    assert.equal(await resolveTarget(externalScript.with({ scheme: 'git' }), false), undefined);
    assert.equal(await resolveTarget(undefined, false), undefined);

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
    console.log('PASS: external script and package, workspace root selection, virtual documents, workspace folder changes');

    const blender = process.env.BLENDPYBRIDGE_TEST_BLENDER;
    if (blender) {
        const checkStartup = require('./startup.cjs');
        await checkStartup(blender, path.dirname(fixture), nested, externalScript);
    }
};
