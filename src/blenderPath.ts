import * as vscode from 'vscode';

const setting = 'blenderPath';
const legacyKey = 'pathExecBlender';

function configuredPath() {
    return vscode.workspace.getConfiguration('blendpybridge').inspect<string>(setting)?.globalValue;
}

export function blenderPath(context: vscode.ExtensionContext): string {
    return configuredPath() ?? context.globalState.get<string>(legacyKey) ?? '';
}

export async function saveBlenderPath(value: string | undefined) {
    await vscode.workspace.getConfiguration('blendpybridge').update(setting, value, vscode.ConfigurationTarget.Global);
}

export async function migrateBlenderPath(context: vscode.ExtensionContext) {
    const previous = context.globalState.get<string>(legacyKey);
    if (previous) {
        if (configuredPath() === undefined) {
            await saveBlenderPath(previous);
        }
        await context.globalState.update(legacyKey, undefined);
    }
}
