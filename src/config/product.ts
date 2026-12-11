/**
 * Nombre visible de esta instancia. El producto es openQomu; una instancia
 * puede rebautizarse con VITE_PRODUCT_NAME sin tocar el resto del código.
 */
export const PRODUCT_NAME = import.meta.env.VITE_PRODUCT_NAME?.trim() || 'openQomu'
/** Identificador técnico compartido: almacenamiento, enlaces y scopes. */
export const PRODUCT_SLUG = 'openqomu'
export const PRODUCT_TAGLINE = 'Tu equipo, en sintonía'
