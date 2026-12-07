import * as os from 'os';
import * as fs from 'fs';
import { randomBytes } from 'crypto';
import * as net from 'net';
import { setTimeout as delay } from 'timers/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { resolveTarget } from './target';
import { blenderPath, migrateBlenderPath, saveBlenderPath } from './blenderPath';
import { registerSettingsPage } from './settings';




interface Session {
    executable: string;
    endpoint: string;
    token: string;
    port?: number;
}

function isBlenderExecutable(file: string) {
    const name = path.basename(file).toLowerCase();
    if (!path.isAbsolute(file) || (process.platform === 'win32' ? name !== 'blender.exe' : !name.startsWith('blender'))) {
        return false;
    }
    try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

function removeEndpoint(session: Session) {
    for (const file of [session.endpoint, path.join(path.dirname(session.endpoint), 'port.tmp')]) {
        fs.rmSync(file, { force: true });
    }
    fs.rmdirSync(path.dirname(session.endpoint));
}

function sendCommand(session: Session, action: 'run' | 'stop', file: string) {
    const { port } = session;
    if (port === undefined) { return; }
    const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.end(JSON.stringify({ token: session.token, action, file }) + '\n');
    });
    let response = '';
    client.setEncoding('utf8');
    client.on('data', chunk => { response += chunk; });
    client.on('end', () => {
        try {
            const result = JSON.parse(response);
            if (result.error) { vscode.window.showErrorMessage(result.error); }
            for (const warning of result.warnings ?? []) { vscode.window.showWarningMessage(warning); }
        } catch {
            vscode.window.showErrorMessage(vscode.l10n.t('Blender closed the connection without a response.'));
        }
    });
    client.on('error', err => vscode.window.showErrorMessage(vscode.l10n.t('Could not connect to Blender: {0}', err.message)));
}

// activate срабатывает при активации расширения
export async function activate(context: vscode.ExtensionContext) {
    try {
        await migrateBlenderPath(context);
    } catch (error) {
        vscode.window.showWarningMessage(vscode.l10n.t('Could not migrate the saved Blender path: {0}', String(error)));
    }

    let terminal: vscode.Terminal | undefined;
    let session: Session | undefined;
    let starting = false;

    const refreshSettings = registerSettingsPage(context, () => session?.executable);
    function clearSession() {
        const closedSession = session;
        session = undefined;
        terminal = undefined;
        if (closedSession) {
            try {
                removeEndpoint(closedSession);
            } catch (error) {
                console.warn('Could not remove the BlendPyBridge endpoint:', error);
            }
        }
        refreshSettings();
    }
    context.subscriptions.push({ dispose: () => { terminal?.dispose(); clearSession(); } });
    context.subscriptions.push(vscode.window.onDidCloseTerminal(closedTerminal => {
        if (closedTerminal === terminal) {
            clearSession();
        }
    }));

    async function selectBlenderExecutable(): Promise<string | undefined> {
        const windows = process.platform === 'win32';
        const allFiles = { [vscode.l10n.t('All files')]: ['*'] };
        const selection = await vscode.window.showOpenDialog({
            title: vscode.l10n.t('Select the Blender executable'),
            canSelectMany: false,
            openLabel: vscode.l10n.t('Select'),
            filters: windows ? { [vscode.l10n.t('Executable files')]: ['exe'], ...allFiles } : allFiles
        });
        if (!selection?.length) {
            void vscode.window.showWarningMessage(vscode.l10n.t('No Blender executable was selected.'));
            return undefined;
        }
        const file = selection[0].fsPath;
        if (!isBlenderExecutable(file)) {
            void vscode.window.showErrorMessage(windows
                ? vscode.l10n.t('Select a valid blender.exe file.')
                : vscode.l10n.t('Select an executable file whose name starts with blender.'));
            return undefined;
        }
        await saveBlenderPath(file);
        return file;
    }

    async function waitForBridge(launched: Session): Promise<Session | undefined> {
        const deadline = performance.now() + 60_000;
        while (session === launched && performance.now() < deadline) {
            if (fs.existsSync(launched.endpoint)) {
                const port = Number(fs.readFileSync(launched.endpoint, 'ascii'));
                if (Number.isInteger(port) && port > 0 && port <= 65535) {
                    launched.port = port;
                    void vscode.window.showInformationMessage(vscode.l10n.t('Blender is running and BlendPyBridge is ready.'));
                    return launched;
                }
            }
            await delay(100);
        }
        const message = session === launched
            ? vscode.l10n.t('BlendPyBridge did not become ready in Blender within 60 seconds.')
            : vscode.l10n.t('Blender closed before BlendPyBridge was ready.');
        void vscode.window.showErrorMessage(message);
        return undefined;
    }

    async function startBlender(): Promise<Session | undefined> {
        starting = true;
        try {
            if (!session) {
                let executable = blenderPath(context);
                if (!executable || !isBlenderExecutable(executable)) {
                    if (executable) {
                        void vscode.window.showWarningMessage(vscode.l10n.t('The saved Blender executable is unavailable · Path: {0}', executable));
                    }
                    executable = await selectBlenderExecutable() ?? '';
                    if (!executable) { return undefined; }
                }

                const launched: Session = {
                    executable,
                    endpoint: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blendpybridge-')), 'port'),
                    token: randomBytes(32).toString('hex')
                };
                session = launched;
                try {
                    terminal = vscode.window.createTerminal({
                        name: 'BlendPyBridge', isTransient: true, shellPath: executable,
                        shellArgs: ['--python', path.join(context.extensionPath, 'scripts', 'socketBlenderBridge.py')],
                        env: {
                            BLENDPYBRIDGE_ENDPOINT: launched.endpoint,
                            BLENDPYBRIDGE_TOKEN: launched.token,
                            BLENDPYBRIDGE_L10N: JSON.stringify(vscode.l10n.bundle ?? {})
                        }
                    });
                } catch (error) {
                    clearSession();
                    throw error;
                }
                terminal.show();
                refreshSettings();
            }
            return await waitForBridge(session);
        } catch (error) {
            void vscode.window.showErrorMessage(vscode.l10n.t('Could not start Blender or prepare the bridge: {0}', String(error)));
            return undefined;
        } finally {
            starting = false;
        }
    }

    function reportStarting(): boolean {
        if (!starting) { return false; }
        void vscode.window.showInformationMessage(vscode.l10n.t('Blender is starting. Waiting for BlendPyBridge.'));
        return true;
    }

    context.subscriptions.push(vscode.commands.registerCommand('blendpybridge.startBlender', async () => {
        if (reportStarting()) { return; }
        if (session?.port !== undefined) {
            void vscode.window.showInformationMessage(vscode.l10n.t('Blender is already running and BlendPyBridge is ready.'));
            return;
        }
        await startBlender();
    }));

    function registerTargetCommand(id: string, root: boolean, action: 'run' | 'stop') {
        context.subscriptions.push(vscode.commands.registerCommand('blendpybridge.' + id, async () => {
            if (reportStarting()) { return; }

            const file = await resolveTarget(vscode.window.activeTextEditor?.document.uri, root);
            if (!file) {
                void vscode.window.showErrorMessage(root
                    ? vscode.l10n.t('Open a file from a workspace folder that contains __init__.py at its root.')
                    : vscode.l10n.t('Open a .py file saved on disk.'));
                return;
            }
            if (reportStarting()) { return; }

            let readySession = session;
            if (readySession?.port === undefined) {
                if (action === 'stop') {
                    void vscode.window.showWarningMessage(vscode.l10n.t('No Blender session is ready to receive commands.'));
                    return;
                }
                if (!readySession && !vscode.workspace.getConfiguration('blendpybridge').get<boolean>('startBlenderOnRun', true)) {
                    void vscode.window.showErrorMessage(vscode.l10n.t('Start Blender with the BlendPyBridge command first.'));
                    return;
                }
                readySession = await startBlender();
            }
            if (readySession && readySession === session) {
                sendCommand(readySession, action, file);
            }
        }));
    }
    registerTargetCommand('runEntirePackage', true, 'run');
    registerTargetCommand('runCurrScript', false, 'run');
    registerTargetCommand('stopEntirePackage', true, 'stop');
    registerTargetCommand('stopCurrScript', false, 'stop');

    context.subscriptions.push(vscode.commands.registerCommand('blendpybridge.pathExecSel', async () => {
        const file = await selectBlenderExecutable();
        if (file) {
            void vscode.window.showInformationMessage(vscode.l10n.t('Selected Blender executable: {0}', file));
        }
    }));

    const disposablePathExecClean = vscode.commands.registerCommand('blendpybridge.pathExecClean', async () => {
        for (const key of ['blenderPaths', 'pathBlenderExe', 'pathExecBlender', 'pathExecPython']) {
            await context.globalState.update(key, undefined);
        }
        await saveBlenderPath(undefined);
        refreshSettings();
        vscode.window.showInformationMessage(vscode.l10n.t('The saved Blender executable path was cleared.'));
    });
    context.subscriptions.push(disposablePathExecClean);

    const disposablePathExecShow = vscode.commands.registerCommand('blendpybridge.pathExecShow', () => {
        const pathExecBlender = blenderPath(context);

        if (pathExecBlender) {
            vscode.window.showInformationMessage(vscode.l10n.t('Blender executable: {0}', pathExecBlender), vscode.l10n.t('OK'));
        } else {
            vscode.window.showWarningMessage(vscode.l10n.t('The Blender executable path is not set.'));
        }
    });

    context.subscriptions.push(disposablePathExecShow);



    // Вывод всех путей для формирования команд
    let disposableShowPathsProject = vscode.commands.registerCommand('blendpybridge.showPathsProject', async () => {
        const uri = vscode.window.activeTextEditor?.document.uri;
        const folder = uri && vscode.workspace.getWorkspaceFolder(uri);
        const currentFile = await resolveTarget(uri, false);
        const rootPackage = await resolveTarget(uri, true);
        const none = vscode.l10n.t('none');
        vscode.window.showInformationMessage(
            vscode.l10n.t('Workspace folder: {0} · Root package: {1} · Active file target: {2}', folder?.uri.fsPath ?? none, rootPackage ?? none, currentFile ?? none),
            vscode.l10n.t('OK')
        );
    });

    context.subscriptions.push(disposableShowPathsProject);


}




// Функция, срабатывающая при деактивации аддона
export function deactivate() {}
