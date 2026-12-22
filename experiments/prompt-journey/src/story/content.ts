/** All words and numbers of the story, Dutch and English side by side. */
export interface Caption { nl: [string, string]; en: [string, string] }
const c = (nl1: string, nl2: string, en1: string, en2: string): Caption => ({ nl: [nl1, nl2], en: [en1, en2] });

export const PROMPT = { nl: 'Waarom is de lucht blauw?', en: 'Why is the sky blue?' };
export const TOKENS = ['Waarom', 'is', 'de', 'lucht', 'blauw', '?'];
/** Illustrative token numbers. */
export const TOKEN_IDS = [120467, 382, 334, 98153, 61204, 30];
export const ANSWER = ['Omdat', 'lucht', 'blauw', 'licht', 'sterker', 'verstrooit', 'dan', 'rood', 'licht.'];
export const ANSWER_EN = 'Because air scatters blue light more strongly than red light.';
/** Illustrative next-word odds. */
export const CANDIDATES: [string, number][] = [['Omdat', 62], ['De', 17], ['Dat', 9], ['Blauw', 5], ['Door', 3]];

/** Willma paper, Table II: first token after 227.2 ms, of which 31.9 ms is the model itself. */
export const CLOCK = { gateway: 195.3, total: 227.2 };

/** Who looks at whom, in percent (illustration). Rows: the word that looks; it can only look back. */
export const ATTENTION: Record<number, number[]> = { 4: [12, 14, 8, 52, 14], 5: [34, 5, 3, 28, 24, 6] };
/** Best guesses for the next word on the way up through the layers (illustration). */
export const GUESSES: [number, [string, number][]][] = [
  [0, [['blauw', 6], ['is', 5], ['de', 4]]],
  [9, [['Het', 12], ['Dat', 11], ['De', 9]]],
  [18, [['De', 24], ['Omdat', 20], ['Dat', 15]]],
  [27, [['Omdat', 45], ['De', 21], ['Dat', 12]]],
  [35, [['Omdat', 62], ['De', 17], ['Dat', 9]]],
];

/** A tiny corner of meaning space: [word, x, y, z, group]. Real models use 2880 directions, not 3. */
export const SPACE: [string, number, number, number, number][] = [
  ['lucht', 0.36, 0.40, -0.10, 0], ['hemel', 0.48, 0.47, -0.16, 0], ['wolk', 0.29, 0.52, -0.22, 0], ['zon', 0.53, 0.33, -0.05, 0], ['regen', 0.42, 0.58, -0.30, 0], ['wind', 0.60, 0.53, -0.28, 0],
  ['blauw', 0.10, 0.20, 0.02, 1], ['rood', -0.02, 0.13, -0.06, 1], ['groen', 0.16, 0.10, -0.12, 1], ['geel', 0.03, 0.26, -0.18, 1], ['kleur', 0.21, 0.27, -0.08, 1],
  ['Waarom', -0.46, 0.44, -0.04, 2], ['Omdat', -0.35, 0.51, -0.12, 2], ['hoe', -0.58, 0.38, -0.12, 2], ['wat', -0.54, 0.54, -0.22, 2], ['daarom', -0.40, 0.60, -0.26, 2],
  ['is', -0.30, 0.18, 0.02, 3], ['was', -0.41, 0.12, -0.08, 3], ['wordt', -0.24, 0.09, -0.16, 3],
  ['de', -0.62, 0.17, -0.02, 4], ['het', -0.70, 0.24, -0.12, 4], ['een', -0.68, 0.10, -0.16, 4],
  ['?', -0.17, 0.41, 0.0, 5], ['!', -0.10, 0.49, -0.12, 5], ['.', -0.08, 0.38, -0.20, 5],
  ['fiets', 0.64, 0.12, -0.10, 6], ['trein', 0.73, 0.20, -0.20, 6], ['auto', 0.72, 0.07, -0.24, 6],
];

/** Eight people at once: question, then the answer pieces that arrive one per round. */
export const USERS: [string, string[]][] = [
  ['Waarom is de lucht blauw?', ['Omdat', 'lucht', 'blauw', 'licht', 'sterker', 'verstrooit']],
  ['Vertaal “fiets” naar Spaans', ['bicicleta', '✓']],
  ['What is entropy?', ['A', 'measure', 'of', 'how', 'many', 'ways']],
  ['Maak een quizvraag over cellen', ['Welk', 'deel', 'van', 'de', 'cel', 'maakt']],
  ['Fix my Python loop', ['You', 'forgot', 'the', 'colon', 'after', 'range']],
  ['Hoofdstad van Friesland?', ['Leeuwarden', '✓']],
  ['Vat dit artikel samen', ['Het', 'artikel', 'laat', 'zien', 'dat', 'planten']],
  ['Explain DNA to a child', ['DNA', 'is', 'a', 'recipe', 'book', 'inside']],
];
/** Who takes the seat of somebody who is done. */
export const NEXT_USERS: Record<number, [string, string[]]> = {
  1: ['Wat is een zwart gat?', ['Een', 'plek', 'waar', 'zelfs']],
  5: ['Solve x² = 9', ['x', '=', '3', 'or']],
};

export const HINT = {
  fibre: { nl: 'Knijp het licht en volg de lijn', en: 'Pinch the light, follow the line' },
  facade: { nl: 'Knijp en trek de gevel omlaag', en: 'Pinch and pull the facade down' },
  rack: { nl: 'Trek de server naar je toe', en: 'Pull the server towards you' },
  lid: { nl: 'Til het deksel op', en: 'Lift the lid' },
  gpu: { nl: 'Trek de GPU eruit', en: 'Pull out the GPU' },
  cooler: { nl: 'Til de koeler op', en: 'Lift off the cooler' },
  die: { nl: 'Breng de vraag naar de chip', en: 'Bring the question to the chip' },
  space: { nl: 'Zet “lucht” op zijn plek', en: 'Put “lucht” (sky) in its place' },
  climb: { nl: 'Neem de lift door 36 lagen', en: 'Ride up through 36 layers' },
  unit: { nl: 'Til een rekenblokje op', en: 'Lift out one tensor core' },
  slider: { nl: 'Schuif om te rekenen', en: 'Slide to compute' },
  word: { nl: 'Zet het woord op de lege plek', en: 'Put the word in the empty slot' },
  users: { nl: 'Schuif: laat meer mensen toe', en: 'Slide: let more people in' },
  again: { nl: 'Nog een keer', en: 'Once more' },
};

export const CAP = {
  intro: c('227 milliseconden', 'Iemand bij SURF stelt AI een vraag. AI schrijft het antwoord stukje voor stukje. Wij volgen hoe het allereerste woord ontstaat.',
    '227 milliseconds', 'Someone at SURF asks AI a question. AI writes its answer piece by piece. We follow how the very first word is made.'),
  fibre: c('Door de glasvezel', 'De vraag wordt licht en schiet naar datacenter AMS17, 250 meter verderop. Dat duurt een miljoenste seconde.',
    'Into the fibre', 'The question becomes light and shoots to data center AMS17, 250 metres away. It takes a millionth of a second.'),
  facade: c('73 meter computers', 'AMS17 is een toren voor computers, niet voor mensen. Achter de gevel zitten servers, stroom en koeling.',
    '73 metres of computers', 'AMS17 is a tower for computers, not for people. Behind the facade are servers, power and cooling.'),
  floor: c('Omhoog', 'De vraag zoekt de machines van SURF. Vraag en antwoord blijven in Nederland.',
    'Going up', 'The question finds the SURF machines. Question and answer stay in the Netherlands.'),
  room: c('Willma, de AI-hub', 'Hier draait SURF open AI-modellen voor het Nederlandse onderwijs. Oranje is jouw vraag. Blauw is van anderen.',
    'Willma, the AI hub', 'Here SURF runs open AI models for Dutch education. Amber is your question. Blue belongs to others.'),
  rack: c('Eerst: software', 'Voordat er iets berekend wordt, moet je vraag bij de juiste GPU komen. Dat regelt de software in deze server.',
    'Software first', 'Before anything is computed, your question has to reach the right GPU. The software in this server takes care of that.'),

  door: c('1. De voordeur', 'Je vraag komt binnen als een versleuteld bericht. Apache maakt het open. Er staat gewoon tekst in, plus de naam van het model.',
    '1. The front door', 'Your question arrives as an encrypted message. Apache opens it. Inside is plain text, plus the name of the model.'),
  check: c('2. De controle', 'Wie ben je? Mag jij dit model gebruiken? Pas als alles klopt krijgt je vraag een nummer. De tekst zelf wordt niet opgeslagen.',
    '2. The check', 'Who are you? May you use this model? Only then does your question get a number. The text itself is not stored.'),
  queue: c('3. De lopende band', 'Kafka is een lopende band voor berichten. Alles schuift netjes op volgorde door, ook als het druk is.',
    '3. The conveyor', 'Kafka is a conveyor belt for messages. Everything moves along in order, even when it is busy.'),
  plan: c('4. De planner', 'Welke GPU heeft genoeg geheugen? Dit model vraagt 96 GB. De kleine kaarten vallen af. Slurm houdt de gekozen GPU vrij.',
    '4. The scheduler', 'Which GPU has enough memory? This model asks for 96 GB. The small cards drop out. Slurm reserves the chosen GPU.'),
  engine: c('5. De motor', 'Op die GPU staat het model al klaar in vLLM. Jouw vraag stapt in bij de vragen van anderen. Tot hier: zo’n 195 ms.',
    '5. The engine', 'On that GPU, the model is already waiting inside vLLM. Your question joins those of others. So far: about 195 ms.'),

  lid: c('Ware grootte', 'Deze server is zo groot als in het echt. Kijk er maar eens in.',
    'Actual size', 'This server is as big as the real thing. Take a look inside.'),
  bus: c('Acht GPU’s, één voor jou', 'Je vraag gaat via de processor naar de gekozen GPU. Het hele taalmodel past op die ene kaart.',
    'Eight GPUs, one for you', 'Your question passes the processor on its way to the chosen GPU. The whole language model fits on that one card.'),
  gpu: c('Jouw GPU', 'Eén kaart, tot 600 watt. Zoveel als een kleine magnetron.',
    'Your GPU', 'One card, up to 600 watts. As much as a small microwave oven.'),
  cooler: c('Onder de koeler', 'In het midden de chip, die rekent. Eromheen het geheugen, dat onthoudt. Meer is er niet nodig.',
    'Under the cooler', 'In the middle the chip, which computes. Around it the memory, which remembers. That is all it takes.'),
  memory: c('Dit is het taalmodel', 'Elk blokje is 1 GB. Blauw zijn de gewichten: miljarden getallen, geleerd uit heel veel tekst. Ze veranderen niet terwijl jij praat.',
    'This is the language model', 'Each tile is 1 GB. Blue are the weights: billions of numbers, learned from a huge amount of text. They do not change while you talk.'),
  die: c('Eén opdracht', 'De chip krijgt steeds dezelfde opdracht: hier is een tekst, wat is het volgende stukje?',
    'One task', 'The chip always gets the same task: here is some text, what is the next piece?'),

  tokens: c('Tekst wordt tokens', 'Het model leest geen letters maar stukjes tekst: tokens. Elk token heeft een vast nummer.',
    'Text becomes tokens', 'The model does not read letters but pieces of text: tokens. Every token has a fixed number.'),
  vectors: c('Tokens worden getallen', 'Achter elk nummer hoort een rij van 2880 getallen. Die rij beschrijft wat het woord betekent. Je ziet er hier 14.',
    'Tokens become numbers', 'Each number stands for a row of 2880 numbers. That row describes what the word means. You see 14 of them here.'),
  space: c('Een ruimte vol betekenis', 'Zie die getallen als coördinaten. Dan heeft elk woord een plek. Woorden die op elkaar lijken, zijn buren.',
    'A space full of meaning', 'Think of those numbers as coordinates. Then every word has a place. Words that are alike are neighbours.'),
  constel: c('De vraag als sterrenbeeld', 'Zes tokens, zes plekken. Maar “lucht” kan van alles betekenen: hemel, zuurstof, opluchting. De woorden moeten elkaar nog leren kennen.',
    'The question as a constellation', 'Six tokens, six places. But “lucht” can mean sky, air or relief. The words still have to get to know each other.'),

  stack: c('Het model: 36 lagen', 'De tokens gaan door 36 lagen, van onder naar boven. Elke laag doet twee dingen: overleggen en nadenken. Dit heet een transformer.',
    'The model: 36 layers', 'The tokens pass through 36 layers, from bottom to top. Each layer does two things: confer and think. This is a transformer.'),
  attention: c('Overleggen: attention', 'Elk woord kijkt terug: wie is belangrijk voor mij? “blauw” let op “lucht”. Het laatste token verzamelt alles wat nodig is voor het volgende woord.',
    'Confer: attention', 'Every word looks back: who matters to me? “blauw” (blue) looks at “lucht” (sky). The last token gathers all it needs for the next word.'),
  mlp: c('Nadenken: de MLP', 'Nu werkt elk token alleen. Er zijn 128 experts, en per token komen er 4 in actie. Hier zit veel van de geleerde kennis.',
    'Think: the MLP', 'Now each token works alone. There are 128 experts, and 4 of them step in for each token. Much of the learned knowledge sits here.'),
  climb: c('Een gok die scherper wordt', 'Volg het laatste token omhoog. Na elke laag weet het beter wat er moet volgen. Bovenin ligt het antwoord.',
    'A guess that gets sharper', 'Follow the last token up. After every layer it knows better what should come next. The answer waits at the top.'),

  chip: c('Terug naar de hardware', 'Waar gebeurt dat allemaal? Hier. Jij bent 5 centimeter lang. Er zijn 188 rekenkernen. De plattegrond is een illustratie.',
    'Back to the hardware', 'Where does all that happen? Here. You are 5 centimetres tall. There are 188 compute cores. The floor plan is an illustration.'),
  layers: c('Eén golf is één laag', 'Elke golf is een laag van het model: overleggen, nadenken, door. 36 golven voor één nieuw woord.',
    'One wave is one layer', 'Every wave is one layer of the model: confer, think, move on. 36 waves for one new word.'),
  unit: c('752 tensor cores', 'De oranje torentjes doen maar één ding, maar dat razendsnel: tabellen vermenigvuldigen.',
    '752 tensor cores', 'The amber towers do only one thing, but incredibly fast: multiply tables of numbers.'),
  matIntro: c('Daar bestaat alles uit', 'Overleggen en nadenken zijn op het laagste niveau hetzelfde: jouw woorden (links) maal wat het model leerde (boven).',
    'What it is all made of', 'At the lowest level, conferring and thinking are the same: your words (left) times what the model learned (top).'),
  matSlide: c('Rij maal kolom', 'Vermenigvuldig een rij met een kolom en tel op. Dat is één nieuw getal. Jij bepaalt het tempo.',
    'Row times column', 'Multiply a row by a column and add it up. That gives one new number. You set the pace.'),
  matMany: c('Miljarden keren', 'Voor elk token gebruikt het model ruim 5 miljard gewichten. Dat is alles. Geen magie, wel heel veel rekenwerk.',
    'Billions of times', 'For each token, the model uses over 5 billion weights. That is all. No magic, just an enormous amount of arithmetic.'),

  odds: c('Het volgende woord', 'Hier deden we het voor. Uit het laatste token komt een kans voor elk mogelijk volgend token. (Deze kansen zijn een voorbeeld.)',
    'The next word', 'This is what it was all for. The last token yields a probability for every possible next token. (These odds are an example.)'),
  word: c('Eén woord erbij', 'Na 227 milliseconden is het eerste woord er. Meer doet een taalmodel niet: steeds één stukje erbij.',
    'One word added', 'After 227 milliseconds, the first word is there. A language model does nothing else: always one more piece.'),

  notes: c('En nu weer van voren af aan?', 'Voor het tweede woord moet het model de hele vraag weer kennen. Daarom bewaart elk token een notitie: een label (key) en de inhoud (value).',
    'Start all over again?', 'For the second word, the model needs the whole question again. So every token leaves a note: a label (key) and its content (value).'),
  kv: c('De KV-cache', 'Oranje is rekenen, paars is teruglezen. Zonder notities reken je elk woord steeds opnieuw uit. Met notities alleen het nieuwste.',
    'The KV cache', 'Amber is computing, purple is looking up. Without notes you recompute every word each time. With notes, only the newest one.'),
  batch: c('Hoe helpt één GPU iedereen?', 'Iedereen is een rij in dezelfde tabel. De gewichten komen één keer langs, en elke rij krijgt een nieuw woord. Klaar? Dan schuift de volgende aan.',
    'How can one GPU serve everyone?', 'Everyone is a row in the same table. The weights pass by once, and every row gets a new word. Done? Then the next person takes the seat.'),
  users: c('Tot het geheugen vol is', 'Elk gesprek heeft eigen notities in het geheugen. vLLM verdeelt ze in kleine bladzijden, zodat er geen plek verloren gaat.',
    'Until the memory is full', 'Every conversation keeps its own notes in memory. vLLM splits them into small pages, so that no space is wasted.'),

  home: c('Het eerste woord is thuis', '“Omdat”. Eén oogknipper na de vraag.',
    'The first word is home', '“Omdat”, Dutch for “because”. One blink after the question.'),
  stream: c('Woord voor woord', 'Elk volgend woord maakt dezelfde reis door de 36 lagen. Dankzij de notities gaat dat nu veel sneller.',
    'Word by word', 'Every next word makes the same trip through the 36 layers. Thanks to the notes, it is much faster now.'),
  finale: c('Niet alleen jij', 'In één maand kwamen er 3,5 miljoen verzoeken binnen: meer dan één per seconde. Op eigen hardware, in Nederland.',
    'Not just you', 'In one month, 3.5 million requests came in: more than one every second. On our own hardware, in the Netherlands.'),
};

/** The software stops: code on the left (simplified), what your message looks like now on the right. */
export interface Stop { name: string; file: string; code: string[]; hot: number[]; card: [string, string][] }
export const STOPS: Stop[] = [
  { name: 'Apache', file: 'https request', hot: [3, 4], code: ['POST /api/chat/completions', 'Authorization: Bearer ••••••', '', '{ "model": "gpt-oss-120b",', '  "messages": [{ "content":', '    "Waarom is de lucht blauw?" }],', '  "stream": true }'],
    card: [['vraag · question', 'Waarom is de lucht blauw?'], ['model', 'gpt-oss-120b']] },
  { name: 'FastAPI', file: 'webserver.py', hot: [2, 3], code: ['@api.post("/chat/completions")', 'async def chat(request):', '    user = authenticate(request.key)', '    check_access(user, request.model)', '    packet = Packet(id=new_id(),', '                    data=request)'],
    card: [['wie · who', 'student  ✓'], ['mag dit · allowed', 'gpt-oss-120b  ✓'], ['nummer · id', '#4821']] },
  { name: 'Kafka', file: 'webserver.py', hot: [0, 1], code: ['kafka.send("scheduler-input",', '           packet)', '', '# elders, tegelijk · meanwhile:', 'for packet in kafka.listen(', '        "scheduler-input"):', '    queue.append(packet)'],
    card: [['nummer · id', '#4821'], ['status', 'in de rij · queued'], ['voor je · ahead', '3']] },
  { name: 'Scheduler', file: 'scheduler.py', hot: [2, 3, 4], code: ['need = vram("gpt-oss-120b")  # 96 GB', '', 'gpu = smallest(', '    g for g in cluster.gpus', '    if g.memory >= need)', '', 'slurm.submit(model, gpu)', '# al gestart? sla over · running? skip'],
    card: [['nodig · needs', '96 GB'], ['L40S, 48 GB', '✕'], ['RTX PRO 6000, 96 GB', '✓  GPU 6']] },
  { name: 'vLLM', file: 'modelrunner.py', hot: [1, 2], code: ['for packet in kafka.listen(me):', '    async for token in \\', '            vllm.generate(packet):', '        kafka.send(packet.webserver,', '                   token)', '', '# elk token gaat meteen terug', '# every token goes straight back'],
    card: [['nummer · id', '#4821'], ['status', 'rekent · computing'], ['antwoord · answer', '▯']] },
];
