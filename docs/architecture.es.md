# Architecture

Español · [English](architecture.md)

## Visión general

openQomu es una aplicación React de página única que habla con el backend a través de puertos. El dominio no conoce React, Firebase ni Capacitor, así que el mismo producto funciona con Firestore, con un almacén de demostración en el navegador o con un adaptador de backend futuro.

```
presentación ──▶ app (contenedor) ──▶ puertos del dominio ──▶ adaptadores
      │                                                        │
      └────────────── estado de React, hooks ──────────────────┘
```

## Capas

| Ruta | Responsabilidad |
| --- | --- |
| `src/domain` | Entidades, servicios puros, validación, reglas de permisos e interfaces de puertos. Sin dependencias de frameworks. |
| `src/app` | Composición de dependencias (`createContainer`), proveedores, rutas y arranque del espacio. |
| `src/infrastructure` | Adaptadores: `firebase`, `demo`, `capacitor`, `push`. |
| `src/presentation` | Páginas, componentes de funcionalidades, primitivas de interfaz y hooks. |
| `src/lib` | Utilidades pequeñas sin framework: fechas, URLs, clases CSS. |
| `src/config` | `PRODUCT_NAME` sale de `VITE_PRODUCT_NAME`. `PRODUCT_SLUG` es el identificador técnico fijo `openqomu`. |

## Puertos y adaptadores

`src/domain/ports` declara una interfaz por agregado: espacios, miembros, canales, mensajes, tableros, tareas, páginas, archivos, carpetas, tokens MCP, dispositivos y la cola de notificaciones. Hoy hay dos adaptadores:

- **demo**: almacén en memoria persistido en `localStorage` y archivos en `IndexedDB`. Se elige automáticamente cuando faltan las credenciales de Firebase.
- **firebase**: colecciones de Firestore, Firebase Auth y Storage opcional. Se elige cuando existen las seis variables `VITE_FIREBASE_*`.

`src/app/container.ts` importa el adaptador de forma perezosa, de modo que el paquete de demostración no descarga el SDK de Firebase y viceversa.

Añadir un backend significa implementar los puertos; no hay que tocar dominio ni presentación. Consulta [roadmap.es.md](roadmap.es.md).

## Modelo de datos

| Entidad | Clave | Notas |
| --- | --- | --- |
| Espacio | `workspaces/{workspaceId}` | Slug más sufijo aleatorio, inmutable. |
| Miembro | `workspaces/{id}/members/{uid}` | Rol: `owner`, `admin` o `member`. |
| Canal | `workspaces/{id}/channels/{channelId}` | Público o privado con `memberIds`. |
| Mensaje | `workspaces/{id}/channels/{channelId}/messages/{messageId}` | Cuerpo, adjuntos, reacciones, respuesta, `deletedAt`. |
| Tablero | `workspaces/{id}/boards/{boardId}` | Las columnas tienen `id`, `name`, `color` e `isDone`. No hay límite de trabajo en curso. |
| Tarea | `workspaces/{id}/boards/{boardId}/tasks/{taskId}` | Prioridad, etiquetas, dependencias, responsables, revisor. |
| Página | `workspaces/{id}/pages/{pageId}` | Documento de texto enriquecido. |
| Archivo | `workspaces/{id}/files/{fileId}` | Metadatos en Firestore, binario según el backend. |
| Carpeta | `workspaces/{id}/folders/{folderId}` | Árbol de la biblioteca de archivos. |
| Token MCP | `mcpTokens/{tokenHash}` | Colección raíz. Hash y scopes; el secreto se muestra una sola vez. |
| Dispositivo | `users/{uid}/devices/{deviceId}` | Token FCM por instalación. |
| Cola de push | `pushOutbox/{eventId}` | Cola raíz que procesa el Worker de push. |

El borrado de mensajes es lógico: `deletedAt` marca la lápida, la interfaz la muestra una hora y después `push-worker` borra el documento. Los archivos pasan por papelera antes del borrado definitivo. Las tareas completadas conservan `completedAt`; a los 15 días `push-worker` borra la tarea, sus comentarios, los metadatos de sus adjuntos y las referencias desde dependientes. También borra los binarios guardados en Firestore o Firebase Storage. Los binarios de S3, Supabase y el backend local permanecen en su almacén, porque este Worker no tiene esas credenciales. Por eso las métricas de finalización del dashboard describen el tablero actual y los últimos 15 días.

## Flujo de ejecución

1. `main.tsx` monta los proveedores: tema, autenticación y espacios.
2. `createContainer()` elige el adaptador según el entorno de compilación.
3. Los proveedores se suscriben a los flujos de espacios, canales y tableros y los exponen mediante hooks.
4. Las mutaciones pasan por métodos de repositorio que validan antes con servicios de dominio.
5. Las notificaciones se escriben en la cola; el Worker de push las entrega a FCM.

## Tiempo real

Los listeners `onSnapshot` de Firestore mantienen chat, tableros y estado de escritura. La presencia se deduce de `lastActiveAt`. En modo demo el almacén notifica a los suscriptores de forma síncrona.

## Frontera de seguridad

El cliente no es de confianza. `firestore.rules` y `storage.rules` imponen pertenencia, roles, inmutabilidad de campos y límites de tamaño. Consulta [security.es.md](security.es.md).

## Decisiones

Los registros de decisiones de arquitectura están en [adr/](adr/).
