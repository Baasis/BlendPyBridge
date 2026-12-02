import bpy


class BRIDGEDEMO_PT_scene(bpy.types.Panel):
    bl_label = 'Тест A · Сцена'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'Bridge Test'

    def draw(self, context):
        self.layout.prop(context.scene, 'frame_current', text='Кадр')


def register():
    bpy.utils.register_class(BRIDGEDEMO_PT_scene)


def unregister():
    bpy.utils.unregister_class(BRIDGEDEMO_PT_scene)
