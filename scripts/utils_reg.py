import importlib
import importlib.util
import json
import os
import sys
import traceback
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from types import FunctionType, MethodType, ModuleType
from typing import NamedTuple

import bpy


class LoadedAddon(NamedTuple):
    file: Path
    module: ModuleType
    search_dir: str
    callbacks: dict


# Ссылки принадлежат только текущему процессу Blender.
active = {}
added_paths = set()

# VS Code передаёт словарь языка своего окна при запуске Blender.
translations = json.loads(os.environ.pop('BLENDPYBRIDGE_L10N', '{}'))


def tr(message, *args):
    return translations.get(message, message).format(*args)


def owned(name, package):
    return name == package or name.startswith(package + '.')


def registered_classes(name):
    # RNA-типы Blender не образуют единое дерево Python-наследования от Struct.
    pending = [getattr(bpy.types, key) for key in dir(bpy.types)]
    seen = set()
    result = []
    while pending:
        cls = pending.pop()
        if not isinstance(cls, type) or cls in seen:
            continue
        seen.add(cls)
        pending.extend(type.__subclasses__(cls))
        if owned(cls.__module__, name) and 'bl_rna' in vars(cls):
            result.append(cls)
    return result


def defining_function(callback):
    while isinstance(callback, partial):
        callback = callback.func
    if isinstance(callback, MethodType):
        callback = callback.__func__
    return callback if isinstance(callback, FunctionType) else None


def registered_callbacks(name):
    modules = [module for key, module in sys.modules.copy().items()
               if owned(key, name) and isinstance(module, ModuleType)]
    namespaces = {id(vars(module)) for module in modules}
    found = {}

    def remember(slot, callback):
        function = defining_function(callback)
        if function is not None and id(function.__globals__) in namespaces:
            found[slot, id(callback)] = callback

    for slot in dir(bpy.app.handlers):
        handlers = getattr(bpy.app.handlers, slot)
        if isinstance(handlers, list):
            for callback in handlers:
                remember(slot, callback)
    # У Blender нет перечисления таймеров. Проверяем точные объекты, сохранённые в модулях.
    for module in modules:
        for callback in tuple(vars(module).values()):
            if defining_function(callback) is not None and bpy.app.timers.is_registered(callback):
                remember('timer', callback)
    return found


def clean_callbacks(recorded, observed):
    messages = []
    for key, callback in {**observed, **recorded}.items():
        slot, _ = key
        if slot == 'timer':
            if not bpy.app.timers.is_registered(callback):
                continue
        else:
            handlers = getattr(bpy.app.handlers, slot)
            if not any(item is callback for item in handlers):
                continue

        function = defining_function(callback)
        name = f'{function.__module__}.{function.__qualname__}'
        label = f'{slot}: {name}'
        if key not in recorded:
            if slot == 'timer':
                messages.append(tr('Timer is still active · Function: {0}', name))
            else:
                messages.append(tr('Handler is still active · Event: {0} · Function: {1}', slot, name))
        elif slot == 'timer':
            bpy.app.timers.unregister(callback)
            messages.append(tr('The bridge removed a remaining timer: {0}', label))
        else:
            handlers[:] = [item for item in handlers if item is not callback]
            messages.append(tr('The bridge removed a remaining handler: {0}', label))
    return messages


def unload(name):
    target = active[name]
    observed = registered_callbacks(name)
    failures = []
    callback = getattr(target.module, 'unregister', None)
    if callback:
        try:
            callback()
        except (Exception, SystemExit):
            traceback.print_exc()
            failures.append(tr('unregister() failed. See the Blender terminal for details.'))
    observed.update(registered_callbacks(name))
    failures.extend(clean_callbacks(target.callbacks, observed))
    for message in failures:
        print(message, flush=True)
    for cls in registered_classes(name):
        try:
            bpy.utils.unregister_class(cls)
        except (Exception, SystemExit):
            traceback.print_exc()
    remaining = registered_classes(name)
    if remaining:
        names = ', '.join(f'{cls.__module__}.{cls.__qualname__}' for cls in remaining)
        raise RuntimeError(tr('Unloading could not finish · Classes still registered: {0}', names))
    for key in list(sys.modules):
        if owned(key, name):
            del sys.modules[key]
    del active[name]
    search_dir = target.search_dir
    if search_dir in added_paths and all(entry.search_dir != search_dir for entry in active.values()):
        if search_dir in sys.path:
            sys.path.remove(search_dir)
        added_paths.discard(search_dir)
    return failures


def execute(action, filename):
    file = Path(filename).resolve()
    package = file.name == '__init__.py'
    name = file.parent.name if package else file.stem
    if action not in ('run', 'stop') or file.suffix != '.py':
        raise ValueError(tr('Unknown command or file type.'))
    if action == 'run' and not file.is_file():
        raise FileNotFoundError(tr('Python file not found: {0}', file))
    for addon in bpy.context.preferences.addons:
        if addon.module == name or addon.module.rsplit('.', 1)[-1] == name:
            raise RuntimeError(tr('The add-on {0} is enabled in Blender. Disable it before debugging.', addon.module))
    warnings = []
    if name in active:
        if active[name].file != file:
            raise RuntimeError(tr('The name {0} is already in use · Loaded file: {1}', name, active[name].file))
        warnings = unload(name)
    elif action == 'stop':
        raise RuntimeError(tr('The bridge has not started {0}.', file))
    if action == 'stop':
        return warnings
    if name in sys.stdlib_module_names or any(owned(key, name) or owned(name, key) for key in sys.modules):
        raise RuntimeError(tr('The module name {0} is already in use outside the bridge.', name))
    directory = str(file.parent.parent if package else file.parent)
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    if directory not in sys.path:
        sys.path.insert(0, directory)
        added_paths.add(directory)
    importlib.invalidate_caches()
    sys.modules[name] = module
    active[name] = LoadedAddon(file, module, directory, {})
    try:
        # При быстрых правках одинакового размера Python может принять старый .pyc за актуальный.
        with TemporaryDirectory(prefix='blendpybridge-import-') as cache:
            previous = sys.pycache_prefix, sys.dont_write_bytecode
            sys.pycache_prefix, sys.dont_write_bytecode = cache, True
            try:
                spec.loader.exec_module(module)
                if hasattr(module, 'register'):
                    module.register()
            finally:
                sys.pycache_prefix, sys.dont_write_bytecode = previous
                active[name].callbacks.update(registered_callbacks(name))
    except (Exception, SystemExit):
        unload(name)
        raise
    return warnings
