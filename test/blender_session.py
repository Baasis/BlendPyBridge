"""Проверка работающего сокета и регистрации в отдельном Blender с заводской сценой."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('blender', type=Path)
    parser.add_argument('--addon', type=Path, help='Дополнительный совместимый пакет для проверки регистрации')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='bridge-test-') as tmp:
        directory = Path(tmp)
        port_file = directory / 'port'
        token = secrets.token_hex(32)
        env = dict(os.environ, BLENDPYBRIDGE_ENDPOINT=str(port_file), BLENDPYBRIDGE_TOKEN=token,
                   BLENDER_USER_RESOURCES=tmp, TMPDIR=tmp, TMP=tmp, TEMP=tmp)
        packages = directory / 'addons'
        shutil.copytree(ROOT / 'test/addons', packages)
        first = packages / 'bridge_demo/__init__.py'
        second = packages / 'bridge_demo_tools/__init__.py'
        args_blender = [str(args.blender), '--factory-startup', '--disable-autoexec',
                        '--python-expr', 'import sys; sys.dont_write_bytecode = True',
                        '--python', str(ROOT / 'scripts/socketBlenderBridge.py')]
        process = subprocess.Popen(args_blender, env=env)
        try:
            deadline = time.monotonic() + 60
            while not port_file.exists():
                if process.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError('Blender не запустил сервер')
                time.sleep(0.1)
            address = ('127.0.0.1', int(port_file.read_text()))

            def command(action, file):
                with socket.create_connection(address, timeout=30) as client:
                    request = dict(action=action, file=str(file), token=token)
                    client.sendall(json.dumps(request).encode() + b'\n')
                    with client.makefile('rb') as response:
                        result = json.load(response)
                if 'error' in result:
                    raise RuntimeError(result['error'])
                return result['warnings']

            def check_classes(present, absent):
                probe = directory / 'bridge_assertions.py'
                probe.write_text(f'import bpy\nfor n in {present!r}: assert hasattr(bpy.types, n), n\n'
                                 f'for n in {absent!r}: assert not hasattr(bpy.types, n), n\n', encoding='utf-8')
                command('run', probe)
                command('stop', probe)

            temp_check = directory / 'bridge_temp_check.py'
            temp_check.write_text('import bpy\nfrom pathlib import Path\n'
                                  f'assert Path(bpy.app.tempdir).resolve().is_relative_to(Path({tmp!r}).resolve()), bpy.app.tempdir\n',
                                  encoding='utf-8')
            command('run', temp_check)
            command('stop', temp_check)
            a, b = 'BRIDGEDEMO_PT_scene', 'BRIDGEDEMOTOOLS_PT_objects'
            command('run', first)
            command('run', second)
            if args.addon:
                command('run', args.addon.resolve())
            check_classes([a, b], [])
            # Старая версия unregister бросает исключение, следующая меняет имя класса.
            source = first.read_text(encoding='utf-8')
            first.write_text(source.replace('bpy.utils.unregister_class('+a+')', "raise ValueError('test')"), encoding='utf-8')
            command('run', first)
            first.write_text(source.replace(a, a+'_new'), encoding='utf-8')
            assert command('run', first), 'Ожидалось предупреждение старого unregister'
            check_classes([a+'_new', b], [a])
            command('stop', first)
            check_classes([b], [a, a+'_new'])
            command('stop', second)
            if args.addon:
                command('stop', args.addon.resolve())
            check_classes([], [a, a+'_new', b])
            print('PASS: run, reload, fallback cleanup, rename, independent stop', address, flush=True)
            quit_script = directory / 'bridge_quit.py'
            quit_script.write_text("import bpy\ndef close():\n    bpy.ops.wm.quit_blender()\n"
                                   "bpy.app.timers.register(close, first_interval=0.25)\n", encoding='utf-8')
            command('run', quit_script)
            process.wait(timeout=20)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()


if __name__ == '__main__':
    main()
