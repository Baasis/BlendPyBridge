import * as vscode from 'vscode';
import { blenderPath } from './blenderPath';

interface CommandEntry {
    command: string;
    title: string | { value: string };
}

function html(text: string) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function commandLink(id: string, ...args: string[]) {
    return html('command:' + id + (args.length ? '?' + encodeURIComponent(JSON.stringify(args)) : ''));
}

function settingsHtml(context: vscode.ExtensionContext, webview: vscode.Webview, running: string | undefined) {
    const t = vscode.l10n.t;
    const manifest = context.extension.packageJSON;
    const commands: CommandEntry[] = manifest.contributes.commands;
    const bindings: { command: string; key: string }[] = manifest.contributes.keybindings;
    const descriptions: Record<string, string> = {
        startBlender: t('Start a Blender session connected to this window.'),
        runEntirePackage: t('Load or reload the package at the root of the active workspace folder.'),
        stopEntirePackage: t('Unload the package at the root of the active workspace folder.'),
        runCurrScript: t('Run the active .py file, or load its package when the file is __init__.py.'),
        stopCurrScript: t('Unload the script or package selected by the active Python file.'),
        pathExecSel: t('Browse for the Blender executable to use on the next launch.'),
        pathExecShow: t('Show the configured executable path in a notification.'),
        pathExecClean: t('Remove the saved path from this machine.'),
        showPathsProject: t('Show the workspace folder and both run targets for the active file.'),
        openSettings: t('Open this settings tab.')
    };
    const rows = Object.entries(descriptions).map(([id, description]) => {
        const entry = commands.find(item => item.command === 'blendpybridge.' + id)!;
        const title = typeof entry.title === 'string' ? entry.title : entry.title.value;
        const shortcut = bindings.find(item => item.command === entry.command);
        const defaultKey = shortcut ? '<small>' + html(t('Default: {0}', shortcut.key)) + '</small>' : '';
        const link = commandLink('workbench.action.openGlobalKeybindings', '@command:' + entry.command);
        return `<li><div><h3>${html(title)}</h3><p>${html(description)}</p>${defaultKey}</div>
            <a href="${link}" aria-label="${html(t('Edit shortcut for {0}', title))}">${html(t('Edit shortcut'))}</a></li>`;
    }).join('');
    const configured = blenderPath(context);
    const css = webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', 'settings.css'));
    return `<!DOCTYPE html>
<html lang="${html(vscode.env.language)}"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${html(css.toString())}"><title>BlendPyBridge</title></head>
<body><main><h1>BlendPyBridge</h1>
<section><h2>${html(t('Blender executable'))}</h2>
<dl><dt>${html(t('Next launch'))}</dt><dd>${html(configured || t('No executable selected'))}</dd>
${running ? `<dt>${html(t('Running Blender'))}</dt><dd>${html(running)}</dd>` : ''}</dl>
<div class="actions"><a class="button" href="${commandLink('blendpybridge.pathExecSel')}">${html(t('Browse…'))}</a>
${configured ? `<a href="${commandLink('blendpybridge.pathExecClean')}">${html(t('Clear path'))}</a>` : ''}</div></section>
<section><h2>${html(t('Keyboard shortcuts'))}</h2><ul>${rows}</ul></section>
<footer><a href="${commandLink('extension.open', context.extension.id)}">${html(t('Extension details in VS Code'))}</a>
<a href="https://github.com/Baasis/BlendPyBridge">${html(t('GitHub repository'))}</a></footer>
</main></body></html>`;
}

export function registerSettingsPage(context: vscode.ExtensionContext, runningBlender: () => string | undefined) {
    let panel: vscode.WebviewPanel | undefined;
    function refresh() {
        if (panel) {
            panel.webview.html = settingsHtml(context, panel.webview, runningBlender());
        }
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('blendpybridge.openSettings', () => {
            if (panel) {
                panel.reveal();
                return;
            }
            panel = vscode.window.createWebviewPanel('blendpybridge.settings', vscode.l10n.t('BlendPyBridge Settings'), vscode.ViewColumn.Active, {
                enableCommandUris: ['blendpybridge.pathExecSel', 'blendpybridge.pathExecClean', 'workbench.action.openGlobalKeybindings', 'extension.open'],
                localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
            });
            panel.onDidDispose(() => { panel = undefined; });
            refresh();
        }),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('blendpybridge.blenderPath')) {
                refresh();
            }
        }),
        { dispose: () => panel?.dispose() }
    );
    return refresh;
}
