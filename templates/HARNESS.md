<!-- sddharness:managed v{{VERSION}} — este archivo lo regenera `sddharness upgrade`. Las reglas propias del repo van en docs/CONVENTIONS.md. -->
# Harness

Este repo usa un flujo SDD (Spec-Driven Development) controlado por `.harness/`. Antes de actuar, el agente lee este archivo y `docs/` (sobre todo `docs/CONVENTIONS.md`, que tiene las reglas propias del repo).

## Reglas obligatorias

- El agente de la sesión entrevista, escribe tests e implementa. El harness **no lanza ningún LLM**: guarda estado, ejecuta gates deterministas y escribe memoria.
- Si falta `.harness/`, instálalo con `npx -y github:madgIitch/SDDHarness init`. Para actualizar: `npx -y github:madgIitch/SDDHarness upgrade --commit` (commitea solo los ficheros del harness, no el trabajo en curso).
- No implementar una feature sin `spec_approved: true`.
- **Decisiones del dev sin teclear comandos.** `approve`, `force-ready`, `critique --sellar`, `scope`, `max-active`, `test-cmd`, `test-patterns`, `test-support`, `shelve`/`postpone` y `done` los decide el dev, pero **nunca le pidas que escriba un comando**: pregúntale con opciones (en Claude Code, con la herramienta de preguntas), enseñándole lo que decide (resumen, suposiciones ⚠️, scope…), y si dice que sí, ejecútalo tú añadiendo `--confirmado "<lo que dijo>"`. Queda registrado en `progress/dev-confirmations.md`. Sin un sí explícito, no lo ejecutes.
- **Features abiertas a la vez** (`testing`, `in_progress` o `review_pending`): como mucho `rules.max_active_features` (por defecto 1; el dev lo cambia con `node .harness/spec.mjs max-active <n>`), y solo si sus `dependencies` están en `done`.
- En paralelo, **cada fichero es de una sola feature**: `start` rechaza scopes que se solapen. Cada `tests-ready` congela solo los tests con su etiqueta `[<id>/Rn]`, y cada `--verify` commitea solo lo suyo: su scope, sus tests, su `spec/` y la memoria compartida (`docs/`, `progress/`, `spec.json`). Lo demás (otras features, otra sesión en el mismo árbol, cambios del dev) se queda sin commitear y se lista. Los gates de typecheck, lint y tests sí ven el árbol entero: si el trabajo a medias de otra feature los rompe, termínalo o apártalo antes.
- Respetar el `scope` aprobado. Siempre se permiten `docs/`, `spec/`, `progress/` y las entrevistas.
- **Nunca editar a mano** `spec.json`, `.harness/gates.config.json`, los scripts del harness (`.harness/*.mjs`, `hooks/`, `roles/`) ni `.claude/settings.json`: los cambios de estado van por `node .harness/spec.mjs …`. El resto de `.harness/` (scripts o tests propios del repo) sigue las reglas normales de fase y scope.
- Ajustes del dev en `spec.json`, con comando y no a mano: `spec.mjs test-support <id> <ruta>…` (fixtures que se pueden escribir en la fase de tests) y `spec.mjs test-patterns "<patrón>"` (qué cuenta como test) y `spec.mjs test-cmd "<glob>" "<comando con {files}>"` (con qué se ejecuta cada tipo de test; uno por lenguaje si hay varios), `spec.mjs scope <id> <ruta|glob>…` (ajustar el scope de una feature aprobada sin reabrir su entrevista) y `spec.mjs max-active <n>`. Si los necesitas, pregúntale al dev con opciones y ejecútalos tú con `--confirmado`; nunca le propongas scripts `node -e`.
- Mantener `docs/ARCHITECTURE.md`, `docs/CONVENTIONS.md` y `docs/DECISIONS.md` como memoria durable.
- Si un comando del harness dice «Estado guardado, pero NO se pudo commitear» (sale con código 3), **no lo repitas**: el cambio de estado ya está hecho. Ejecuta el commit que imprime. Antes de hacerlo, el harness ya reintentó unos segundos por si había otro git en marcha.
- En Claude Code, el hook `.harness/hooks/guard.mjs` hace cumplir estas reglas mientras trabajas. Si te bloquea, no lo rodees: díselo al dev.

## Roles (contexto limpio)

Las fases críticas las hace un agente que **no ha visto** el trabajo anterior. En Claude Code son los subagentes `sdd-spec-critic`, `sdd-test-author` y `sdd-diff-reviewer` (en `.claude/agents/`); a cada uno se le pasa solo el id de la feature. En otros agentes, una sesión nueva con el prompt del rol y nada más.

**Quien redactó la entrevista no escribe la crítica**, ni siquiera "repasándola" después: comparte sus puntos ciegos y le sale un resumen de suposiciones en vez de una crítica. Si no puedes lanzar un subagente, pide al dev que abra una sesión nueva.

| Fase | Rol | Ve | No ve |
|--|--|--|--|
| Crítica adversarial del spec | `sdd-spec-critic` · `.harness/roles/spec-critic.md` | entrevista, `docs/`, código | la conversación de la entrevista |
| Tests de aceptación | `sdd-test-author` · `.harness/roles/test-author.md` | `spec/<id>-<name>/`, `docs/` | la implementación |
| Implementación | `.harness/roles/implementer.md` | spec, tests congelados | — |
| Revisión del diff | `sdd-diff-reviewer` · `.harness/roles/diff-reviewer.md` | spec, diff | el razonamiento del implementador |

## Flujo

1. **Spec** (el agente conduce, el dev decide)
   - `node .harness/spec.mjs interview <id>` crea `.harness/interviews/<id>-<name>.md` (8 dimensiones, scope, acceptance).
   - El agente lee `docs/` y el código y rellena la entrevista con el dev: pregunta concreta por dimensión, `**R:**`, ✅ en las cubiertas, scope y acceptance testables.
   - `node .harness/spec.mjs critique <id>` prepara `.harness/interviews/<id>-<name>.critique.md`, ligado a la versión exacta del acceptance.
   - Lanza el crítico con contexto limpio (subagente `sdd-spec-critic`). Devuelve puntos `❓ [Rn]` con una propuesta para cada uno.
   - El dev decide cada ❓: pregúntale todos los ❓ de una vez, con la propuesta del crítico como opción por defecto. Aceptar la propuesta como `⚠️ [Rn] suposición: …` **no cambia el acceptance ni obliga a otra ronda**: es lo normal para los detalles.
   - Solo si se reescribe el acceptance la crítica caduca: `critique` otra vez abre la **ronda 2, de verificación** (comprueba las resoluciones, no busca huecos nuevos).
   - Como máximo 2 rondas (`rules.max_critique_rounds`). Después no se lanza otro crítico: pregunta al dev si sella la crítica y, si dice que sí, ejecuta `critique <id> --sellar --confirmado "…"`.
   - `node .harness/spec.mjs answer <id>` valida (determinista): dimensiones, scope, acceptance y crítica vigente, sin ❓ y con cada punto ligado a un criterio → `spec_ready`.
2. **Aprobar** (decide el dev): enséñale el acceptance, el scope y las suposiciones ⚠️ y pregúntale si lo aprueba. Con un sí, `node .harness/spec.mjs approve <id> --confirmado "…"` escribe `spec/<id>-<name>/{requirements,design,tasks,critique}.md`.
3. **Empezar**: `node .harness/spec.mjs start <id>` → `testing` (o `in_progress` si la feature no es test-first).
4. **Tests de aceptación** (subagente `sdd-test-author`)
   - Solo tests, al menos uno por criterio, etiquetados `[<id>/R<n>]` en el nombre (o `@req <id>/R<n>` en un comentario).
   - `node .harness/spec.mjs tests-ready <id>`: comprueba que solo se tocaron tests, que cada criterio tiene test y que **fallan** (rojo). Los congela → `in_progress`.
5. **Implementar** (rol `implementer`)
   - Hacer pasar los tests congelados sin modificarlos (gate `frozen-tests`). Se pueden añadir tests unitarios nuevos.
   - `node .harness/orchestrator.mjs --verify <id>`: gates; si pasan, commitea `feat(<name>)`, escribe `progress/` → `review_pending`. Si fallan, imprime el fallo y no cambia el estado.
   - Si un test congelado se tocó por error: `node .harness/spec.mjs restore-tests <id>`.
   - Si un test congelado **está mal**: si el arreglo **no cambia lo que el spec espera** (tipos, fixtures o datos de preparación, aserciones mal acotadas), arréglalo tú con una enmienda — `amend-tests <id> "motivo"` → corrige solo eso → `amend-tests <id> --cerrar` — y avisa al dev en una línea. Si cambiaría el resultado esperado, pregúntale con opciones. El diff de cada enmienda queda en `progress/test-amendments_<name>.md` y lo revisa `sdd-diff-reviewer`.
6. **Revisar**
   - Subagente `sdd-diff-reviewer` → `progress/diffreview_<name>.md` con `Veredicto: APROBADO` o `Veredicto: CAMBIOS`.
   - Smoke test humano y `node .harness/spec.mjs done <id>` (`--sin-revision` solo por decisión del dev).

Modo desatendido (secundario): `HARNESS_AGENT_CMD="<cli que lee el prompt por stdin>" node .harness/orchestrator.mjs` hace las mismas fases, cada una en un proceso nuevo con su rol. Árbol limpio obligatorio.

`node .harness/orchestrator.mjs --dry-run` muestra la cola, lo que está en curso, dependencias, aprobaciones caducadas, apartadas y pospuestas.

## Apartar (`shelved`) y posponer (`postponed`)

Solo cuando el dev lo pide. Ambas conservan entrevista y spec y salen de la cola.

- `node .harness/spec.mjs shelve <id> "motivo"`: no se va a hacer ahora. `unshelve <id>` la reactiva.
- `node .harness/spec.mjs postpone <id> "disparador"`: se hará cuando pase algo observable; conserva la aprobación. `unpostpone <id>` la reactiva. Si ves cumplido el disparador, **avisa al dev**; no la reactives tú.
- Admiten `pending`, `spec_ready`, `blocked` o `testing`. Una feature implementada se cierra con `done` o se revierte con `git revert`. Conviene dejar el motivo en `docs/DECISIONS.md`.

## Gates

Configurados en `.harness/gates.config.json`. Los integrados (`diff-scope`, `tasks-complete`, `acceptance`, `frozen-tests`) van solo con su nombre. Un gate propio del repo va como `cmd` (p. ej. `node scripts/mi-gate.mjs`), **nunca editando `.harness/gates.mjs`**: los scripts del harness se regeneran en cada upgrade.

{{GATES}}

Si un gate falla, `--verify` muestra las líneas de fallo y el final de la salida; la salida completa queda en `.harness/logs/<feature>-<gate>.log` (no se versiona).

## Memoria

- `docs/`: memoria durable (arquitectura, convenciones, decisiones).
- `spec/<id>-<name>/`: spec aprobado de cada feature.
- `progress/`: `current.md`, `history.md`, `impl_<name>.md`, `review_<name>.md`, `diffreview_<name>.md`.
- `.harness/harness-state.json`, `.harness/logs/` y `.harness/frozen/` son locales de la máquina y no se versionan.

## Ramas

{{BRANCHES}}
