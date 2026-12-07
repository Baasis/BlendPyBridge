import hmac
import importlib.util
import json
import os
import queue
import socket
import threading
import traceback
from pathlib import Path

import bpy


def start_bridge():
    endpoint = Path(os.environ.pop('BLENDPYBRIDGE_ENDPOINT'))
    token = os.environ.pop('BLENDPYBRIDGE_TOKEN')
    spec = importlib.util.spec_from_file_location('blendpybridge_loader', Path(__file__).with_name('utils_reg.py'))
    loader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loader)
    commands = queue.Queue()

    def process_commands():
        try:
            request, reply = commands.get_nowait()
        except queue.Empty:
            return 0.05
        try:
            warnings = loader.execute(request['action'], request['file'])
            reply.put({'warnings': warnings})
        except (Exception, SystemExit) as exc:
            traceback.print_exc()
            reply.put({'error': f'{type(exc).__name__}: {exc}'})
        return 0.01

    server = socket.socket()
    server.bind(('127.0.0.1', 0))
    server.listen()

    def listen():
        with server:
            while True:
                conn, _ = server.accept()
                with conn:
                    try:
                        conn.settimeout(3)
                        with conn.makefile('rb') as stream:
                            request = json.loads(stream.readline(65536))
                        if not hmac.compare_digest(request['token'], token):
                            continue
                        reply = queue.Queue(1)
                        commands.put((request, reply))
                        conn.sendall(json.dumps(reply.get()).encode('utf-8'))
                    except (OSError, ValueError, TypeError, KeyError):
                        continue

    bpy.app.timers.register(process_commands, persistent=True)
    threading.Thread(target=listen, daemon=True).start()
    port = server.getsockname()[1]
    pending = endpoint.with_suffix('.tmp')
    pending.write_text(str(port), encoding='ascii')
    pending.replace(endpoint)
    print(loader.tr('BlendPyBridge is ready at 127.0.0.1:{0}', port), flush=True)


start_bridge()
