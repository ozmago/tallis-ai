# Spanish for Tallis (lane i18n-es)

How the Spanish catalogs sound. The English is the source; the voice rules are tallis-site `docs/BRAND.md`.

## Voice

- Spain Spanish (the first market), the **tú** form, plain and short: one idea per line, everyday words. Not a
  translation of each English word: say what a Spanish speaker would say on a phone app ("Vuelve a intentarlo", not
  "Inténtelo de nuevo más tarde").
- No em dashes. Commas, periods, semicolons. Spanish punctuation: ¿…? and ¡…! (rarely needed).
- Sentence case for buttons and titles ("Descargar todo", not "Descargar Todo").
- Short labels: Spanish runs about 20% longer; prefer the shorter word when two are equally clear (a button must fit
  at 360 px).
- No new claim: a Spanish line says what the English line says, never more.
- Our words never reach the customer: no "célula", "VM", "contenedor", "servidor" (except where the English says
  "server"), "token", "prompt", "LLM".

## Words

| English | Spanish |
| --- | --- |
| your computer (the cell) | tu ordenador |
| job | tarea |
| card (an approval card) | tarjeta |
| Approve / Reject | Aprobar / Rechazar |
| send / sent | enviar / enviado |
| Sign in (to a site) | Iniciar sesión (en un sitio) |
| Log in (to Tallis) / Log out | Entrar / Cerrar sesión |
| browser / live screen | navegador / pantalla en directo |
| Take control / Watch | Tomar el control / Ver |
| Memory, Files, Routines, Tables, Activity | Memoria, Archivos, Rutinas, Tablas, Actividad |
| Settings | Ajustes |
| Notifications | Notificaciones |
| agent / agents | agente / agentes |
| chat / New chat | chat / Nuevo chat |
| Stop / Stopped | Parar / Parado |
| Try again (button) / (sentence) | Reintentar / Vuelve a intentarlo. |
| Done / Next / Skip / Skip all / Not now | Listo / Siguiente / Saltar / Saltar todo / Ahora no |
| Save / Cancel / Delete / Undo / Edit | Guardar / Cancelar / Borrar / Deshacer / Editar |
| Copy / Download / Upload / Share / Open / Close / Back | Copiar / Descargar / Subir / Compartir / Abrir / Cerrar / Atrás |
| Loading… | Cargando… |
| plan / trial / upgrade | plan / prueba / mejorar el plan |
| Withdraw from contract | Desistir del contrato |
| Message the founder | Escribe al fundador |
| Invite a friend | Invita a un amigo |
| site (a website) | sitio |
| page | página |
| draft | borrador |

## In code

- `t("key")` from `src/i18n.ts`; counts and names are small functions in the catalog:
  `"files.count": (n: number) => (n === 1 ? "1 archivo" : `${n} archivos`)`.
- Dates and numbers through `Intl` with `locale()` from `src/i18n.ts`, never English month or day words in code.
- Never compare a translated string in logic; compare a code.
