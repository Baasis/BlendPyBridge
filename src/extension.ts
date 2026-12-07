import * as os from 'os';
import * as fs from 'fs';
import { randomBytes } from 'crypto';
import * as net from 'net';
import * as path from 'path';
import * as vscode from 'vscode';
import { resolveTarget } from './target';
import { blenderPath, migrateBlenderPath, saveBlenderPath } from './blenderPath';
import { registerSettingsPage } from './settings';




interface Session {
    executable: string;
    endpoint: string;
    token: string;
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
    if (!fs.existsSync(session.endpoint)) {
        vscode.window.showWarningMessage(vscode.l10n.t('The Blender server is not ready yet.'));
        return;
    }
    const port = Number(fs.readFileSync(session.endpoint, 'ascii'));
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

    // Имя терминала
    const terminalName = "BlendPyBridge";
    // Ссылка на созданный терминал
    let terminal: vscode.Terminal | undefined;

    let session: Session | undefined;
    const refreshSettings = registerSettingsPage(context, () => session?.executable);
    function clearSession() {
        if (session) {
            removeEndpoint(session);
            session = undefined;
        }
        terminal = undefined;
        refreshSettings();
    }
    context.subscriptions.push({ dispose: () => { terminal?.dispose(); clearSession(); } });
    context.subscriptions.push(vscode.window.onDidCloseTerminal(closedTerminal => {
        if (closedTerminal === terminal) {
            clearSession();
        }
    }));

    // Регистрация команды 'blendpybridge.start' в контексте расширения, оперделённую в package.json
    let disposableStart = vscode.commands.registerCommand('blendpybridge.startBlender', async () => {

        // Проверка запущен ли в данный момент терминал чтобы заблокировать старт дубля
        if (terminal) {
            vscode.window.showWarningMessage(vscode.l10n.t('Blender is already running in this session.'));
            return;
        }
        
        const pathExecBlender = blenderPath(context);
        if (!pathExecBlender) {
            vscode.window.showErrorMessage(vscode.l10n.t('Select the Blender executable first.'));
            return;
        }
        if (!isBlenderExecutable(pathExecBlender)) {
            vscode.window.showErrorMessage(vscode.l10n.t('Choose a valid Blender executable in BlendPyBridge settings: {0}', pathExecBlender));
            return;
        }
        let pathEnd;
        let pathBegin;
        const scriptServerSocket = path.join(context.extensionPath, 'scripts', 'socketBlenderBridge.py');

        console.log('%cBlender executable:', 'color: yellow');
        // Получение последнего компонента пути и его покраска
        pathEnd = path.basename(pathExecBlender);
        pathBegin = pathExecBlender.slice(0, pathExecBlender.lastIndexOf(pathEnd));
        console.log(`%c${pathBegin}%c${pathEnd}`, 'color: normal', 'color: orange');

        console.log('%cСерверный скрипт:', 'color: yellow');
        pathEnd = path.basename(scriptServerSocket);
        pathBegin = scriptServerSocket.slice(0, scriptServerSocket.lastIndexOf(pathEnd));
        console.log(`%c${pathBegin}%c${pathEnd}`, 'color: normal', 'color: orange');

        console.log('\n------->->>-->>>->>>> %cSTART_BRIDGE%c <<<<-<<<--<<-<-------', 'color: #FF69B4', 'color: reset');


        // [HKEY_LOCAL_MACHINE\Software\Microsoft\Command Processor\Autorun]
        // New String -> Autorun -> @chcp 65001>nul
        // Создание терминала и запуск Blender с Socket сервером
        session = {
            executable: pathExecBlender,
            endpoint: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blendpybridge-')), 'port'),
            token: randomBytes(32).toString('hex')
        };
        try {
            terminal = vscode.window.createTerminal({
                name: terminalName, isTransient: true, shellPath: pathExecBlender,
                shellArgs: ['--python', scriptServerSocket],
                env: {
                    BLENDPYBRIDGE_ENDPOINT: session.endpoint,
                    BLENDPYBRIDGE_TOKEN: session.token,
                    BLENDPYBRIDGE_L10N: JSON.stringify(vscode.l10n.bundle ?? {})
                }
            });
        } catch (error) {
            clearSession();
            throw error;
        }

        // Отображение окна терминала, если он был скрыт и переключение на нужный
        terminal.show();
        refreshSettings();
    });

    context.subscriptions.push(disposableStart);




    function registerTargetCommand(id: string, root: boolean, action: 'run' | 'stop') {
        context.subscriptions.push(vscode.commands.registerCommand('blendpybridge.' + id, async () => {
            const currentSession = session;
            if (!currentSession) {
                vscode.window.showErrorMessage(vscode.l10n.t('Start Blender with the BlendPyBridge command first.'));
                return;
            }
            const file = await resolveTarget(vscode.window.activeTextEditor?.document.uri, root);
            if (!file) {
                vscode.window.showErrorMessage(root
                    ? vscode.l10n.t('Open a file from a workspace folder that contains __init__.py at its root.')
                    : vscode.l10n.t('Open a .py file saved on disk.'));
                return;
            }
            if (session === currentSession) { sendCommand(currentSession, action, file); }
        }));
    }
    registerTargetCommand('runEntirePackage', true, 'run');
    registerTargetCommand('runCurrScript', false, 'run');
    registerTargetCommand('stopEntirePackage', true, 'stop');
    registerTargetCommand('stopCurrScript', false, 'stop');

    const disposablePathExecSel = vscode.commands.registerCommand('blendpybridge.pathExecSel', async () => {
        const allFiles = { [vscode.l10n.t('All files')]: ['*'] };
        const selection = await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: vscode.l10n.t('Select'),
            filters: process.platform === 'win32'
                ? { [vscode.l10n.t('Executable files')]: ['exe'], ...allFiles }
                : { ...allFiles, [vscode.l10n.t('Executable files')]: ['sh'] }
        });
        if (!selection?.length) {
            vscode.window.showWarningMessage(vscode.l10n.t('No Blender executable was selected.'));
            return;
        }
        const file = selection[0].fsPath;
        if (!isBlenderExecutable(file)) {
            vscode.window.showErrorMessage(vscode.l10n.t('Select blender.exe on Windows or an executable whose name starts with blender on Unix.'));
            return;
        }
        await saveBlenderPath(file);
        vscode.window.showInformationMessage(vscode.l10n.t('Selected Blender executable: {0}', file));
    });
    context.subscriptions.push(disposablePathExecSel);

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
            vscode.l10n.t('Workspace folder: {0}\nF8 target: {1}\nF9 target: {2}', folder?.uri.fsPath ?? none, rootPackage ?? none, currentFile ?? none),
            vscode.l10n.t('OK')
        );
    });

    context.subscriptions.push(disposableShowPathsProject);


}




// Функция, срабатывающая при деактивации аддона
export function deactivate() {}
