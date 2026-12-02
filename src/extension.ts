import * as os from 'os';
import * as fs from 'fs';
import { randomBytes } from 'crypto';
import * as net from 'net';
import * as path from 'path';
import * as vscode from 'vscode';




// Функция для получения путей pathCurrPyFile, pathWorkspace, pathInitFile у проекта
async function getPathsProject() {
    // Получаем объект активного текстового редактора, открытый в данный момент
    const activeEditor = vscode.window.activeTextEditor;

    // Путь активного воркспейса, текуего открытого файла
    let pathWorkspace;
    if (activeEditor) {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(activeEditor.document.uri);
        pathWorkspace = workspaceFolder ? workspaceFolder.uri.fsPath : undefined;
    }

    // Если есть активный текстовый редактор и он определяется как python файл, тогда выводим его путь
    // let pathCurrPyFile = activeEditor && activeEditor.document.languageId === 'python' ? activeEditor.document.uri.fsPath : undefined;
    let pathCurrPyFile;
    if (activeEditor && activeEditor.document.languageId === 'python') {
        // Если активный редактор открыт и в нем Python-файл
        pathCurrPyFile = activeEditor.document.uri.fsPath;
    } else {
        // Если активный редактор не открыт или в нем не Python-файл
        pathCurrPyFile = undefined;
    }

    let pathInitFile;
    if (pathWorkspace) {
        // Кроссплатформенное формирование пути к файлу __init__.py
        const initFilePath = path.join(pathWorkspace, '__init__.py');
        const initFileUri = vscode.Uri.file(initFilePath);

        // Проверка существования файла
        try {
            await vscode.workspace.fs.stat(initFileUri);
            pathInitFile = initFileUri.fsPath;
        } catch (error) {
            pathInitFile = undefined;
        }
    }

    return { pathWorkspace, pathCurrPyFile, pathInitFile };
}




interface Session {
    endpoint: string;
    token: string;
}

function removeEndpoint(session: Session) {
    for (const file of [session.endpoint, path.join(path.dirname(session.endpoint), 'port.tmp')]) {
        fs.rmSync(file, { force: true });
    }
    fs.rmdirSync(path.dirname(session.endpoint));
}

function sendCommand(session: Session, action: 'run' | 'stop', file: string) {
    if (!fs.existsSync(session.endpoint)) {
        vscode.window.showWarningMessage('Сервер Blender ещё не готов.');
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
            vscode.window.showErrorMessage('Blender закрыл соединение без результата.');
        }
    });
    client.on('error', err => vscode.window.showErrorMessage(`Ошибка подключения к Blender: ${err.message}`));
}

// activate срабатывает при активации расширения
export function activate(context: vscode.ExtensionContext) {

    // Имя терминала
    const terminalName = "BlendPyBridge";
    // Ссылка на созданный терминал
    let terminal: vscode.Terminal | undefined;

    let session: Session | undefined;
    function clearSession() {
        if (session) {
            removeEndpoint(session);
            session = undefined;
        }
        terminal = undefined;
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
            vscode.window.showWarningMessage('Экземпляр уже работает');
            return;
        }
        
        // Использование сохраненного пути к Blender
        const pathExecBlender = context.globalState.get<string>('pathExecBlender');
        if (!pathExecBlender) {
            vscode.window.showErrorMessage('Необходимо указать путь к Blender');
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
            endpoint: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blendpybridge-')), 'port'),
            token: randomBytes(32).toString('hex')
        };
        try {
            terminal = vscode.window.createTerminal({
                name: terminalName, isTransient: true, shellPath: pathExecBlender,
                shellArgs: ['--python', scriptServerSocket],
                env: { BLENDPYBRIDGE_ENDPOINT: session.endpoint, BLENDPYBRIDGE_TOKEN: session.token }
            });
        } catch (error) {
            clearSession();
            throw error;
        }

        // Отображение окна терминала, если он был скрыт и переключение на нужный
        terminal.show();
    });

    context.subscriptions.push(disposableStart);




    function registerTargetCommand(id: string, root: boolean, action: 'run' | 'stop') {
        context.subscriptions.push(vscode.commands.registerCommand('blendpybridge.' + id, async () => {
            const currentSession = session;
            if (!currentSession) {
                vscode.window.showErrorMessage('Сначала запустите Blender через Shift+F7.');
                return;
            }
            const { pathWorkspace, pathCurrPyFile, pathInitFile } = await getPathsProject();
            const file = root ? pathInitFile : pathCurrPyFile;
            if (!file || !pathWorkspace) {
                vscode.window.showErrorMessage(root ? 'В корне папки workspace нет __init__.py.' : 'Откройте Python-файл в рабочей области.');
                return;
            }
            if (session === currentSession) { sendCommand(currentSession, action, file); }
        }));
    }
    registerTargetCommand('runEntirePackage', true, 'run');
    registerTargetCommand('runCurrScript', false, 'run');
    registerTargetCommand('stopEntirePackage', true, 'stop');
    registerTargetCommand('stopCurrScript', false, 'stop');

    // Выбор пути к blender
    let disposablePathExecSel = vscode.commands.registerCommand('blendpybridge.pathExecSel', async () => {

        // Проверяем, запущен ли в данный момент терминал
        if (terminal) {
            vscode.window.showWarningMessage('Нельзя изменять путь к Blender, пока он запущен');
            return;
        }

        // 'win32' ? 'windows' : 'linux'
        const platform = os.platform();

        let filters;
        if (platform === "win32") {
            // Для Windows показываем только .exe и все файлы
            filters = {
                'Executable Files': ['exe'],
                'All Files': ['*']
            };
        } else {
            // Для Linux (и других систем, не являющихся Windows) показываем все файлы
            filters = {
                'All Files': ['*'],
                'Executable Files': ['sh'],
            };
        }
    
        const options: vscode.OpenDialogOptions = {
            canSelectMany: false,
            openLabel: 'Select',
            filters: filters
        };


        // Отображение диалогового окна и ожидание выбора файла пользователем
        const fileUri = await vscode.window.showOpenDialog(options);
        if (fileUri && fileUri[0]) {
            // Если файл выбран, получаем его путь
            let pathExecBlender = fileUri[0].fsPath;
            // console.log(`Выбранный путь: ${pathExecBlender}`);

            // Получаем имя файла из полного пути
            const fileName = path.basename(pathExecBlender);
            // console.log(`Имя выбранного файла: ${fileName}`);

            // Проверяем, начинается ли имя файла с 'blender' или 'blender.exe' для различных ОС
            if ((platform === "win32" && fileName === "blender.exe") || (platform !== "win32" && fileName.startsWith("blender"))) {
                // Прерываем асинхронность и запсиываем переменную в глобальное пространство VS Code
                await context.globalState.update('pathExecBlender', pathExecBlender);
                vscode.window.showInformationMessage(`Blender path selected:\n${pathExecBlender}`);
            } else {
                vscode.window.showErrorMessage(`Выбранный файл не соответствует ожидаемому имени. Ожидается "blender" для Unix или "blender.exe" для Windows.`);
            }

        } else {
            // Если файл не был выбран, показываем предупреждающее сообщение
            vscode.window.showWarningMessage('Исполняемый файл Blender не выбран');
        }
    });

    // Добавление команд в подписки контекста расширения, для очистки после отключения расширения
    context.subscriptions.push(disposablePathExecSel);


    // Зачистка глобальных переменных
    let disposablePathExecClean = vscode.commands.registerCommand('blendpybridge.pathExecClean', async () => {

        // Проверяем, запущен ли в данный момент терминал
        if (terminal) {
            vscode.window.showWarningMessage('Нельзя очистить пути, пока Blender запущен');
            return;
        }

        // Здесь список ключей, которые вы хотите удалить
        const keysToDelete = ['blenderPaths', 'pathBlenderExe', 'pathExecBlender', 'pathExecPython'];

        keysToDelete.forEach(async (key) => {
            await context.globalState.update(key, undefined);
        });

        vscode.window.showInformationMessage('Путь к Blender из глобальных переменных был удален');
    });

    context.subscriptions.push(disposablePathExecClean);




    // ######## ######## ######## ######## DEBUG ZONE ######## ######## ######## ########
    // Вывод в\о всплывающие окошки путей к Blender и к Python
    let disposablePathExecShow = vscode.commands.registerCommand('blendpybridge.pathExecShow', async () => {
        // Получение путей из глобального пространства переменных из VS Code
        const pathExecBlender = context.globalState.get<string>('pathExecBlender');

        if (pathExecBlender) {
            vscode.window.showInformationMessage(`Текущий путь Blender: ${pathExecBlender}`, 'OK');
        } else {
            vscode.window.showWarningMessage(`Текущий путь Blender не определен`);
        }
    });

    context.subscriptions.push(disposablePathExecShow);



    // Вывод всех путей для формирования команд
    let disposableShowPathsProject = vscode.commands.registerCommand('blendpybridge.showPathsProject', async () => {
        // Получаем пути проекта
        const { pathWorkspace, pathCurrPyFile, pathInitFile } = await getPathsProject();

        // Если есть воркспейс
        if (pathWorkspace) {
            vscode.window.showInformationMessage(`Путь к главной папки проекта: ${pathWorkspace}`, 'OK');

            if (pathCurrPyFile) {
                vscode.window.showInformationMessage(`Путь к исполняемому Python файлу: ${pathCurrPyFile}`, 'OK');
            } else {
                vscode.window.showWarningMessage('Нет активного Python файла');
            }

            if (pathInitFile) {
                vscode.window.showInformationMessage(`В рабочей области есть __init__.py файл - это пакет: ${pathInitFile}`, 'OK');
            } else {
                vscode.window.showWarningMessage('В рабочей области нет __init__.py файла - проект не является пакетом', 'OK');
            }
        } else {
            vscode.window.showWarningMessage('Нет рабочей области');
        }
    });

    context.subscriptions.push(disposableShowPathsProject);


}




// Функция, срабатывающая при деактивации аддона
export function deactivate() {}
