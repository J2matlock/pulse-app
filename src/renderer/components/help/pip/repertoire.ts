/**
 * Each click draws one ticket. Four tickets for familiar gestures, two for
 * occasional ones and one for a surprise. A ticket stays out until the whole
 * bag is empty. Even a long string of unlucky draws cannot bury an act.
 */
interface Reaction {
  seconds: number
  tickets: 1 | 2 | 4
  says: string
  ownsEyes: boolean
}

function reaction(seconds: number, tickets: Reaction['tickets'], says: string, ownsEyes = true): Reaction {
  return { seconds, tickets, says, ownsEyes }
}

const reactions = {
  supernova: reaction(1.55, 1, 'A little starlight, just for you.'),
  heart: reaction(1.6, 4, 'Thanks for stopping by!'),
  whirl: reaction(1.25, 2, 'Wheee! Back where we started.', false),
  heartbeat: reaction(1.5, 4, "That's the pulse in Pulse.", false),
  hop: reaction(1.1, 4, 'Boing! Press F1 to find me again.', false),
  sparkleCascade: reaction(1.5, 2, 'A sprinkle of stars for your day.', false),
  star: reaction(1.6, 2, 'A gold star for you.'),
  shootingStar: reaction(1.3, 4, 'Quick, make a wish.'),
  tick: reaction(1.4, 2, 'I do love a check mark.'),
  wink: reaction(0.85, 4, 'Psst. My help works offline.'),
  nod: reaction(0.9, 4, 'Nice to see you, too.', false),
  shake: reaction(0.95, 2, 'Just shaking off some stardust.', false),
  glance: reaction(1.1, 4, 'Left, right… there you are!'),
  ringPulse: reaction(1.3, 4, 'Follow the light.', false),
  dizzy: reaction(1.6, 1, 'Whoa, the stars are spinning!'),

  // Constellations. The same sixteen stars fold into each of these shapes.
  butterfly: reaction(1.6, 1, 'Look what just landed.'),
  boat: reaction(1.6, 2, 'A little wind in our sails.'),
  rocket: reaction(1.6, 1, 'Three, two, one… liftoff!'),
  moon: reaction(1.6, 2, 'A sliver of moon, even in daylight.'),
  umbrella: reaction(1.6, 2, 'Room for two under here.'),
  book: reaction(1.6, 4, 'Ready to turn the page?'),
  plane: reaction(1.6, 2, 'One paper plane, folded from light.'),
  bloom: reaction(1.6, 2, 'A flower made of stars.'),
  kite: reaction(1.6, 2, 'Caught a good breeze!'),
  diamond: reaction(1.6, 1, 'Found a little gem.'),
  hourglass: reaction(1.6, 2, 'Take your time. I can wait.'),
  gift: reaction(1.6, 1, 'I wrapped this one myself.'),
  music: reaction(1.6, 2, 'I can hum this one in my head.'),
  snowflake: reaction(1.6, 1, 'One snowflake, sixteen stars.'),
  lantern: reaction(1.6, 1, 'A light for the way ahead.'),
  fish: reaction(1.6, 2, 'Just passing through!'),

  // Small gestures and expressions that keep Pip’s face in view.
  peek: reaction(1.25, 2, 'Peekaboo!'),
  giggle: reaction(1.2, 4, 'That tickles!'),
  bow: reaction(1.2, 2, 'At your service.'),
  stretch: reaction(1.3, 4, 'Aaaah. Good stretch.', false),
  blush: reaction(1.25, 2, 'Oh! You found me.'),
  curious: reaction(1.2, 4, 'What are we working on?'),
  yawn: reaction(1.3, 2, 'Just resting my stars.'),
  sneeze: reaction(1.3, 1, 'Ah… ah… achoo!'),
  whistle: reaction(1.3, 2, 'A quiet little tune.'),
  bowTie: reaction(1.3, 1, 'Dressed for the occasion.'),
  wave: reaction(1.2, 4, 'Hello from this corner of Pulse!'),
  hug: reaction(1.3, 2, 'A little squeeze.'),
  tiptoe: reaction(1.2, 2, 'Shhh… tiny steps.', false),
  bubble: reaction(1.3, 2, 'Pop! There it goes.'),

  // Gravity, orbit, light and wind.
  satellite: reaction(1.5, 2, 'Hello up there!'),
  bounce: reaction(1.45, 2, 'Good catch!'),
  juggle: reaction(1.6, 1, 'One, two, three. Still got them.'),
  infinity: reaction(1.6, 1, 'Around and around forever.'),
  fireflies: reaction(1.3, 2, 'Two tiny visitors.'),
  ripple: reaction(1.25, 4, 'One drop makes a whole pond move.', false),
  pendulum: reaction(1.6, 2, 'Tick, tock, tick.'),
  pinwheel: reaction(1.5, 1, 'Look at those colors spin.'),
  aurora: reaction(1.6, 1, 'The northern lights came to visit.', false),
  breeze: reaction(1.3, 2, 'There goes the last leaf.'),
} satisfies Record<string, Reaction>

export type BoopAct = keyof typeof reactions
export type PipAct = BoopAct | 'assemble'
export const BOOP_ACTS = Object.keys(reactions) as BoopAct[]
export const PIP_ACTS: readonly PipAct[] = ['assemble', ...BOOP_ACTS]

function values<K extends keyof Reaction>(key: K): Record<BoopAct, Reaction[K]> {
  return Object.fromEntries(BOOP_ACTS.map(act => [act, reactions[act][key]])) as Record<BoopAct, Reaction[K]>
}

export const ACT_DURATIONS = { assemble: 0.9, ...values('seconds') }
export const ACT_OWNS_EYES = { assemble: true, ...values('ownsEyes') }
export const BOOP_QUIPS = values('says')
export const ACT_TICKETS = values('tickets')

// These small gestures suit the face in idle, welcome and celebration.
export const FIDGET_ACTS = [
  'glance', 'wink', 'nod', 'stretch', 'curious', 'blush', 'wave', 'shootingStar',
  'fireflies', 'breeze', 'ripple', 'ringPulse',
] as const satisfies readonly BoopAct[]

// Keep symbols recognizable while someone reads. A wave or blush would
// turn the lightbulb into a face. A deliberate greeting can still do that.
export const QUIET_ACTS = ['glance', 'wink', 'nod', 'ringPulse'] as const satisfies readonly (typeof FIDGET_ACTS)[number][]

export interface Draws {
  hello: () => BoopAct
  idle: () => BoopAct
  quiet: () => BoopAct
  freeTime: () => BoopAct
}

/** Keep the next draw playable, even with a constant random source. If an
 * odd-sized bag is over half one act we must play it now to separate the
 * remaining copies. Otherwise prefer acts absent from the last four draws. */
function bag(acts: readonly BoopAct[], random: () => number, recent: BoopAct[]): () => BoopAct {
  const tickets = [1, 2, 3, 4].flatMap(i => acts.filter(act => ACT_TICKETS[act] >= i))
  let remaining: BoopAct[] = []
  return () => {
    if (!remaining.length) remaining = [...tickets]
    const mandatory = remaining.length < 8
      ? remaining.find(act => remaining.filter(other => other === act).length > remaining.length / 2)
      : undefined
    let pool = mandatory ? [mandatory] : remaining
    // Leave two choices in the small reading set. Excluding its last four
    // gestures would otherwise lock Pip into repeating the same order.
    for (const act of recent.slice(0, acts.length - 2)) {
      const filtered = pool.filter(candidate => candidate !== act)
      if (filtered.length) pool = filtered
    }
    const pick = pool[Math.floor(random() * pool.length)] ?? pool[0] ?? 'glance'
    remaining.splice(remaining.indexOf(pick), 1)
    recent.unshift(pick)
    recent.length = Math.min(4, recent.length)
    return pick
  }
}

// Per window. Reopening help, changing topic or moving to a guide continues
// the sequence. No identifying data, preferences or random seeds are stored.
const sessions = new WeakMap<{ random: () => number }, Draws>()

export function drawsFor(env: { random: () => number }): Draws {
  const existing = sessions.get(env)
  if (existing) return existing
  const recent: BoopAct[] = []
  const idle = bag(FIDGET_ACTS, env.random, recent)
  const surprise = bag(BOOP_ACTS, env.random, recent)
  // A user who never clicks can still see every animation. Only the
  // idle, full-size companion gets these occasional larger movements.
  // Keep click tickets separate so waiting cannot consume a rare greeting.
  let quiet = 2
  const freeTime = () => {
    if (quiet > 0) {
      quiet--
      return idle()
    }
    quiet = 2 + Math.floor(env.random() * 3)
    return surprise()
  }
  const draws = { hello: bag(BOOP_ACTS, env.random, recent), quiet: bag(QUIET_ACTS, env.random, recent), idle, freeTime }
  sessions.set(env, draws)
  return draws
}
