const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');
const { saveBlenderPath } = require('../out/blenderPath');

async function waitFor(check, description) {
    const deadline = Date.now() + 30_000;
    do {
        if (await check()) { return; }
        await delay(50);
    } while (Date.now() < deadline);
    throw new Error(description);
}

module.exports = async function checkStartup(blender, directory, entry, external) {
    const profile = path.join(directory, 'blender-profile');
    await fs.mkdir(profile);
    const packageMarker = path.join(directory, 'package-ran');
    const scriptMarker = path.join(directory, 'script-ran');
    for (const [file, marker] of [[entry, packageMarker], [external, scriptMarker]]) {
        const code = `from pathlib import Path\nwith Path(${JSON.stringify(marker)}).open('a') as f:\n    f.write('1')\n`;
        await vscode.workspace.fs.writeFile(file, Buffer.from(code));
    }
    const original = {
        createTerminal: vscode.window.createTerminal,
        showOpenDialog: vscode.window.showOpenDialog,
        showInformationMessage: vscode.window.showInformationMessage,
        showWarningMessage: vscode.window.showWarningMessage,
        showErrorMessage: vscode.window.showErrorMessage
    };
    const notifications = [];
    let terminal;
    let launches = 0;
    let dialogCalls = 0;
    let select = async () => [vscode.Uri.file(blender)];
    const config = vscode.workspace.getConfiguration('blendpybridge');
    const scope = vscode.ConfigurationTarget.Global;
    const originalAutoStart = config.inspect('startBlenderOnRun').globalValue;
    const originalPath = config.inspect('blenderPath').globalValue;
    const run = name => vscode.commands.executeCommand('blendpybridge.' + name);

    async function closeTerminal() {
        if (!terminal) { return; }
        const closing = terminal;
        closing.dispose();
        await waitFor(() => !vscode.window.terminals.includes(closing), 'Test Blender terminal did not close');
        terminal = undefined;
    }

    try {
        vscode.window.showOpenDialog = () => { dialogCalls++; return select(); };
        for (const method of ['showInformationMessage', 'showWarningMessage', 'showErrorMessage']) {
            vscode.window[method] = async message => { notifications.push({ method, message }); };
        }
        vscode.window.createTerminal = options => {
            launches++;
            terminal = original.createTerminal({
                ...options,
                shellArgs: [
                    '--factory-startup', '--disable-autoexec',
                    '--python-expr', 'import sys, time; sys.dont_write_bytecode = True; time.sleep(2)',
                    ...options.shellArgs
                ],
                env: { ...options.env, BLENDER_USER_RESOURCES: profile, TMP: profile, TEMP: profile, TMPDIR: profile }
            });
            return terminal;
        };

        // Явный выбор сохраняет путь и не создаёт терминал.
        await run('pathExecSel');
        assert.equal(config.inspect('blenderPath').globalValue, vscode.Uri.file(blender).fsPath);
        assert.equal(launches, 0);

        await saveBlenderPath(undefined);
        select = async () => undefined;
        await run('startBlender');
        assert.equal(launches, 0);
        assert.ok(notifications.some(item => item.method === 'showWarningMessage'
            && item.message === 'No Blender executable was selected.'));

        await vscode.window.showTextDocument(entry);
        await run('showPathsProject');
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(entry).uri.fsPath;
        assert.ok(notifications.some(item => item.message ===
            `Workspace folder: ${workspaceFolder} · Root package: ${entry.fsPath} · Active file target: ${entry.fsPath}`));
        await config.update('startBlenderOnRun', false, scope);
        await run('runEntirePackage');
        assert.equal(dialogCalls, 2);
        assert.equal(launches, 0);
        await config.update('startBlenderOnRun', true, scope);

        let choose;
        select = () => new Promise(resolve => { choose = resolve; });
        const firstRun = run('runEntirePackage');
        await waitFor(() => choose, 'Expected the package command to open the executable picker');
        await vscode.window.showTextDocument(external);
        await run('startBlender');
        assert.equal(dialogCalls, 3);
        assert.equal(launches, 0);
        choose([vscode.Uri.file(blender)]);
        await waitFor(() => terminal, 'Expected VS Code to start Blender');
        await run('runCurrScript');
        await firstRun;
        await waitFor(async () => (await fs.readFile(packageMarker, 'utf8').catch(() => '')) === '1',
            'Original package did not run after the bridge became ready');
        await assert.rejects(fs.access(scriptMarker), { code: 'ENOENT' });
        assert.ok(notifications.some(item => item.message === 'Blender is starting. Waiting for BlendPyBridge.'));
        assert.equal(notifications.filter(item => item.message === 'Blender is running and BlendPyBridge is ready.').length, 1);

        await run('startBlender');
        assert.equal(launches, 1);
        assert.ok(notifications.some(item => item.message === 'Blender is already running and BlendPyBridge is ready.'));
        await vscode.window.showTextDocument(external);
        await run('runCurrScript');
        await waitFor(async () => (await fs.readFile(scriptMarker, 'utf8').catch(() => '')) === '1',
            'Active script did not run in the existing Blender');
        assert.equal(await fs.readFile(packageMarker, 'utf8'), '1');
        await closeTerminal();
        await run('stopCurrScript');
        assert.equal(launches, 1);
        assert.equal(dialogCalls, 3);

        // Закрытие терминала до готовности отменяет исходный запуск скрипта.
        await vscode.window.showTextDocument(external);
        const interruptedRun = run('runCurrScript');
        await waitFor(() => terminal, 'Expected Blender to start before cancelling');
        const interruptedPid = await terminal.processId;
        assert.ok(interruptedPid);
        await closeTerminal();
        await interruptedRun;
        await waitFor(() => {
            try {
                process.kill(interruptedPid, 0);
                return false;
            } catch (error) {
                if (error.code === 'ESRCH') { return true; }
                throw error;
            }
        }, 'Cancelled Blender process stayed alive');
        assert.ok(notifications.some(item => item.message === 'Blender closed before BlendPyBridge was ready.'));
        assert.equal(await fs.readFile(scriptMarker, 'utf8'), '1');

        const missing = path.join(directory, 'missing', 'blender.exe');
        await saveBlenderPath(missing);
        select = async () => [vscode.Uri.file(blender)];
        await run('startBlender');
        assert.equal(dialogCalls, 4);
        assert.equal(launches, 3);
        assert.ok(notifications.some(item => item.message === `The saved Blender executable is unavailable · Path: ${missing}`));
        assert.equal(notifications.filter(item => item.message === 'Blender is running and BlendPyBridge is ready.').length, 2);
        assert.equal(await fs.readFile(scriptMarker, 'utf8'), '1');
        console.log('PASS: Blender selection and cancellation, disabled auto-start, one startup, original target, interrupted startup, explicit launch with stale path');
    } finally {
        try {
            await closeTerminal();
        } finally {
            Object.assign(vscode.window, original);
        }
        await saveBlenderPath(originalPath);
        await config.update('startBlenderOnRun', originalAutoStart, scope);
    }
};
