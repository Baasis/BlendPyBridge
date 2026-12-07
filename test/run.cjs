const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

async function main() {
    const temporaryRoot = await fs.realpath(os.tmpdir());
    const directory = await fs.mkdtemp(path.join(temporaryRoot, 'blendpybridge-test-'));
    try {
        const workspace = path.join(directory, 'test.code-workspace');
        await fs.mkdir(path.join(directory, 'repo', 'addon'), { recursive: true });
        await fs.mkdir(path.join(directory, 'another'));
        await fs.writeFile(workspace, JSON.stringify({ folders: [{ path: 'repo' }, { path: 'repo/addon' }] }));
        await runTests({
            vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || undefined,
            extensionDevelopmentPath: path.resolve(__dirname, '..'),
            extensionTestsPath: path.join(__dirname, 'suite.cjs'),
            extensionTestsEnv: {
                BLENDPYBRIDGE_TEST_WORKSPACE: workspace,
                BLENDPYBRIDGE_TEST_BLENDER: process.env.BLENDPYBRIDGE_TEST_BLENDER || ''
            },
            launchArgs: [workspace, '--locale=en', '--disable-extensions', '--user-data-dir', path.join(directory, 'profile'),
                '--extensions-dir', path.join(directory, 'extensions')]
        });
    } finally {
        if (path.dirname(await fs.realpath(directory)) === temporaryRoot) {
            await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        }
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
