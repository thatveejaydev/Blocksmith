// Limits shared by validation, tool schemas and the format reference.
export const formats = ['free', 'bedrock']
export const elementTypes = ['cube', 'mesh']
export const unsupportedSections = [
  'backgrounds',
  'skin_model',
  'history',
  'editor_state',
  'animation_controllers',
  'reference_images',
  'export_options',
]
export const maxModelBytes = 32 * 1024 * 1024
export const maxTextureBytes = 16 * 1024 * 1024
export const maxTextureTotal = 48 * 1024 * 1024
export const maxTexturePixels = 16777216
