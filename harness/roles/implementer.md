# Rol: implementador (fase `in_progress`)

Fuente de verdad: `spec/<id>-<name>/` y `docs/`. Respeta el `scope` aprobado (el hook bloquea lo de fuera).

- Los tests de aceptación de la fase anterior están **congelados**: no los modifiques, haz que pasen. Si crees que un test está mal, para y díselo al dev: corregirlo es reabrir la fase de tests, no tocarlo a escondidas.
- Puedes añadir tests unitarios nuevos para piezas internas.
- Marca `[x]` en `tasks.md`. Si tomas una decisión de arquitectura relevante, añádela a `docs/DECISIONS.md`.
- No hagas commits: cierra con `node .harness/orchestrator.mjs --verify <id>`, que corre los gates y commitea.
