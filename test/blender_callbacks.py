"""Запуск через blender --background --factory-startup --python-exit-code 1 --python этот_файл."""
import importlib.util
import sys
import tempfile
from pathlib import Path

import bpy


loader_path = Path(__file__).resolve().parents[1] / 'scripts/utils_reg.py'
spec = importlib.util.spec_from_file_location('bridge_test_loader', loader_path)
loader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(loader)

source = """
import bpy
from functools import partial

def on_save(*args):
    pass

def later(*args):
    pass

def tick(value):
    return None

timer = partial(tick, 1)

def register():
    bpy.app.handlers.save_pre.extend([on_save, on_save])
    bpy.app.timers.register(timer, first_interval=600)

def unregister():
    global timer
    timer = None
    raise ValueError('intentional test error')
"""

with tempfile.TemporaryDirectory() as tmp:
    directory = Path(tmp)
    addon = directory / 'probe.py'
    other = directory / 'probe_tools.py'
    addon.write_text(source, encoding='utf-8')
    other.write_text(source, encoding='utf-8')
    loader.execute('run', addon)
    loader.execute('run', other)
    first, second = sys.modules['probe'], sys.modules['probe_tools']
    first_timer, second_timer = first.timer, second.timer
    duplicate = directory / 'other' / 'probe.py'
    duplicate.parent.mkdir()
    duplicate.write_text(source, encoding='utf-8')
    try:
        loader.execute('run', duplicate)
    except RuntimeError as err:
        assert '·' in str(err) and str(addon.resolve()) in str(err)
    else:
        raise AssertionError('Одноимённая копия принята')
    assert bpy.app.handlers.save_pre.count(first.on_save) == 2
    bpy.app.handlers.load_post.append(first.later)
    bpy.app.timers.register(first.later, first_interval=600)
    messages = loader.execute('stop', addon)
    assert any('load_post' in item and 'probe.later' in item and item.count('·') == 2 for item in messages)
    assert any('probe.later' in item and item.count('·') == 1 for item in messages)
    assert first.later in bpy.app.handlers.load_post
    assert bpy.app.timers.is_registered(first.later)
    bpy.app.timers.unregister(first.later)
    assert first.on_save not in bpy.app.handlers.save_pre
    assert not bpy.app.timers.is_registered(first_timer)
    assert bpy.app.handlers.save_pre.count(second.on_save) == 2
    assert bpy.app.timers.is_registered(second_timer)
    bpy.app.handlers.load_post.remove(first.later)
    loader.execute('stop', other)
    assert second.on_save not in bpy.app.handlers.save_pre
    assert not bpy.app.timers.is_registered(second_timer)
    loader.execute('run', duplicate)
    loader.execute('stop', duplicate)
    print('PASS: handlers, timers, late registration, duplicate and similar names')
