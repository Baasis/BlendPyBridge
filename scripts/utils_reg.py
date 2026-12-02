import importlib
import importlib.util
import sys
import traceback
from pathlib import Path
from tempfile import TemporaryDirectory

import bpy


# Ссылки принадлежат только текущему процессу Blender.
active = {}
added_paths = set()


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


def unload(name):
    _, module, search_dir = active[name]
    failures = []
    callback = getattr(module, 'unregister', None)
    if callback:
        try:
            callback()
        except (Exception, SystemExit):
            traceback.print_exc()
            failures.append('Ошибка unregister(), см. терминал Blender.')
    for cls in registered_classes(name):
        try:
            bpy.utils.unregister_class(cls)
        except (Exception, SystemExit):
            traceback.print_exc()
    if registered_classes(name):
        raise RuntimeError('Остались зарегистрированные классы. Повторный запуск остановлен.')
    for key in list(sys.modules):
        if owned(key, name):
            del sys.modules[key]
    del active[name]
    if search_dir in added_paths and all(entry[2] != search_dir for entry in active.values()):
        if search_dir in sys.path:
            sys.path.remove(search_dir)
        added_paths.discard(search_dir)
    return failures


def execute(action, filename):
    file = Path(filename).resolve()
    package = file.name == '__init__.py'
    name = file.parent.name if package else file.stem
    if action not in ('run', 'stop') or file.suffix != '.py':
        raise ValueError('Неизвестная команда или тип файла.')
    if action == 'run' and not file.is_file():
        raise FileNotFoundError(file)
    for addon in bpy.context.preferences.addons:
        if addon.module == name or addon.module.rsplit('.', 1)[-1] == name:
            raise RuntimeError(f'В настройках Blender включён {addon.module}. Отключите его перед отладкой.')
    warnings = []
    if name in active:
        if active[name][0] != file:
            raise RuntimeError(f'Имя {name} уже занято: {active[name][0]}')
        warnings = unload(name)
    elif action == 'stop':
        raise RuntimeError(f'Мост не запускал {file}')
    if action == 'stop':
        return warnings
    if name in sys.stdlib_module_names or any(owned(key, name) for key in sys.modules):
        raise RuntimeError(f'Имя модуля {name} уже используется вне моста.')
    directory = str(file.parent.parent if package else file.parent)
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    if directory not in sys.path:
        sys.path.insert(0, directory)
        added_paths.add(directory)
    importlib.invalidate_caches()
    sys.modules[name] = module
    active[name] = file, module, directory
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
    except (Exception, SystemExit):
        unload(name)
        raise
    return warnings
