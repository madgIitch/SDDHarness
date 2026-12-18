<!-- sddharness:managed v{{VERSION}} — este archivo lo regenera `sddharness upgrade`. Las reglas propias del repo van en docs/CONVENTIONS.md. -->
# Harness

Este repo usa un flujo SDD (Spec-Driven Development) controlado por `.harness/`. Antes de actuar, el agente lee este archivo y `docs/` (sobre todo `docs/CONVENTIONS.md`, que tiene las reglas propias del repo).

## Reglas obligatorias

- El agente de la sesión entrevista, escribe tests e implementa. El harness **no lanza ningún LLM**: guarda estado, ejecuta gates deterministas y escribe memoria.
- Si falta `.harness/`, instálalo con `npx -y github:madgIitch/SDDHarness init`.
- No implementar una feature sin `spec_approved: true`. La aprobación (`approve`) y `force-ready` los decide el dev; el agente nunca los ejecuta por su cuenta.
- **Una feature a la vez** (`testing`, `in_progress` o `review_pending`), y solo si sus `dependencies` están en `done`.
- Respetar el `scope` aprobado. Siempre se permiten `docs/`, `spec/`, `progress/` y las entrevistas.
- **Nunca editar a mano** `spec.json`, `.harness/gates.config.json` ni los scripts de `.harness/`: los cambios de estado van por `node .harness/spec.mjs …`.
- Mantener `docs/ARCHITECTURE.md`, `docs/CONVENTIONS.md` y `docs/DECISIONS.md` como memoria durable.
- Si un comando del harness dice «Estado guardado, pero NO se pudo commitear» (sale con código 3), **no lo repitas**: el cambio de estado ya está hecho. Ejecuta el commit que imprime. Antes de hacerlo, el harness ya reintentó unos segundos por si había otro git en marcha.
- En Claude Code, el hook `.harness/hooks/guard.mjs` hace cumplir estas reglas mientras trabajas. Si te bloquea, no lo rodees: díselo al dev.

## Roles (contexto limpio)

Las fases críticas las hace un agente que **no ha visto** el trabajo anterior: un subagente en Claude Code o una sesión nueva en otros agentes, con el prompt del rol y nada más.

| Fase | Rol | Ve | No ve |
|--|--|--|--|
| Revisión adversarial del spec | `.harness/roles/spec-critic.md` | entrevista, `docs/`, código | la conversación de la entrevista |
| Tests de aceptación | `.harness/roles/test-author.md` | `spec/<id>-<name>/`, `docs/` | la implementación |
| Implementación | `.harness/roles/implementer.md` | spec, tests congelados | — |
| Revisión del diff | `.harness/roles/diff-reviewer.md` | spec, diff | el razonamiento del implementador |

## Flujo

1. **Spec** (el agente conduce, el dev decide)
   - `node .harness/spec.mjs interview <id>` crea `.harness/interviews/<id>-<name>.md` (8 dimensiones, scope, acceptance).
   - El agente lee `docs/` y el código y rellena la entrevista con el dev: pregunta concreta por dimensión, `**R:**`, ✅ en las cubiertas, scope y acceptance testables.
   - Revisión adversarial con el rol `spec-critic` en la sección `## Revisión adversarial`: cada punto ✅ (resuelta) o ⚠️ (suposición aceptada).
   - `node .harness/spec.mjs answer <id>` valida (determinista) → `spec_ready`.
2. **Aprobar** (dev): `node .harness/spec.mjs approve <id>` → `spec/<id>-<name>/{requirements,design,tasks}.md`.
3. **Empezar**: `node .harness/spec.mjs start <id>` → `testing` (o `in_progress` si la feature no es test-first).
4. **Tests de aceptación** (rol `test-author`)
   - Solo tests, al menos uno por criterio, etiquetados `[<id>/R<n>]` en el nombre (o `@req <id>/R<n>` en un comentario).
   - `node .harness/spec.mjs tests-ready <id>`: comprueba que solo se tocaron tests, que cada criterio tiene test y que **fallan** (rojo). Los congela → `in_progress`.
5. **Implementar** (rol `implementer`)
   - Hacer pasar los tests congelados sin modificarlos (gate `frozen-tests`). Se pueden añadir tests unitarios nuevos.
   - `node .harness/orchestrator.mjs --verify <id>`: gates; si pasan, commitea `feat(<name>)`, escribe `progress/` → `review_pending`. Si fallan, imprime el fallo y no cambia el estado.
   - Si un test congelado se tocó por error: `node .harness/spec.mjs restore-tests <id>`.
6. **Revisar**
   - Rol `diff-reviewer` → `progress/diffreview_<name>.md` con `Veredicto: APROBADO` o `Veredicto: CAMBIOS`.
   - Smoke test humano y `node .harness/spec.mjs done <id>` (`--sin-revision` solo por decisión del dev).

Modo desatendido (secundario): `HARNESS_AGENT_CMD="<cli que lee el prompt por stdin>" node .harness/orchestrator.mjs` hace las mismas fases, cada una en un proceso nuevo con su rol. Árbol limpio obligatorio.

`node .harness/orchestrator.mjs --dry-run` muestra la cola, lo que está en curso, dependencias, aprobaciones caducadas, apartadas y pospuestas.

## Apartar (`shelved`) y posponer (`postponed`)

Solo cuando el dev lo pide. Ambas conservan entrevista y spec y salen de la cola.

- `node .harness/spec.mjs shelve <id> "motivo"`: no se va a hacer ahora. `unshelve <id>` la reactiva.
- `node .harness/spec.mjs postpone <id> "disparador"`: se hará cuando pase algo observable; conserva la aprobación. `unpostpone <id>` la reactiva. Si ves cumplido el disparador, **avisa al dev**; no la reactives tú.
- Admiten `pending`, `spec_ready`, `blocked` o `testing`. Una feature implementada se cierra con `done` o se revierte con `git revert`. Conviene dejar el motivo en `docs/DECISIONS.md`.

## Gates

Configurados en `.harness/gates.config.json`:

{{GATES}}

Si un gate falla, `--verify` muestra las líneas de fallo y el final de la salida; la salida completa queda en `.harness/logs/<feature>-<gate>.log` (no se versiona).

## Memoria

- `docs/`: memoria durable (arquitectura, convenciones, decisiones).
- `spec/<id>-<name>/`: spec aprobado de cada feature.
- `progress/`: `current.md`, `history.md`, `impl_<name>.md`, `review_<name>.md`, `diffreview_<name>.md`.
- `.harness/harness-state.json`, `.harness/logs/` y `.harness/frozen/` son locales de la máquina y no se versionan.

## Ramas

{{BRANCHES}}
