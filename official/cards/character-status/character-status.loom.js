// ==LoomScript==
// @format       1
// @id           example.character-status
// @name         Character Status
// @version      1.0.0
// @runtime      client-sandbox
// @capability   state.read
// @contribution {"kind":"text-transform","id":"character-status","rule":{"name":"Character Status Marker","enabled":true,"orderIndex":100,"matcher":{"kind":"regex","pattern":"<CharacterStatus>(?<body>[\\s\\S]*?)</CharacterStatus>","flags":"g"},"effect":{"kind":"mark","markerType":"character-status"},"targets":["narrative"],"phases":["display"],"roles":["assistant"]}}
// @contribution {"kind":"renderer","id":"status-panel","name":"Character Status Panel","surface":"narrative.entry.inline","scope":"node","inputs":["match:character-status"]}
// ==/LoomScript==

function readMatchedBodies(context) {
  return context.inputs
    .filter(input => input.kind === 'match')
    .map(input => input.value?.namedCaptures?.body?.trim() || input.value?.match || '')
    .filter(Boolean)
}

function mountStatus(root, context) {
  const items = readMatchedBodies(context)
  const section = globalThis.document.createElement('section')
  const heading = globalThis.document.createElement('strong')
  heading.textContent = 'Character status'
  const content = globalThis.document.createElement('pre')
  content.textContent = items.length > 0 ? items.join('\n\n') : 'No character status data is available.'
  section.append(heading, content)
  root.replaceChildren(section)
}

export const renderers = {
  'status-panel': {
    mount(root, context) {
      mountStatus(root, context)
    },
  },
}
