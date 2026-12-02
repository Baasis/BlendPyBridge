import bpy


class BRIDGEDEMOTOOLS_PT_objects(bpy.types.Panel):
    bl_label = 'Тест B · Объекты'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'Bridge Test'

    def draw(self, context):
        self.layout.label(text=f'Объектов в сцене: {len(context.scene.objects)}')


def register():
    bpy.utils.register_class(BRIDGEDEMOTOOLS_PT_objects)


def unregister():
    bpy.utils.unregister_class(BRIDGEDEMOTOOLS_PT_objects)
