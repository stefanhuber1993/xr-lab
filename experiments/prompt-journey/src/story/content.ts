/** All words and numbers of the story, Dutch and English side by side. */
export interface Caption { nl: [string, string]; en: [string, string] }
const c = (nl1: string, nl2: string, en1: string, en2: string): Caption => ({ nl: [nl1, nl2], en: [en1, en2] });

export const PROMPT = { nl: 'Waarom is de lucht blauw?', en: 'Why is the sky blue?' };
export const ANSWER = ['Omdat', 'lucht', 'blauw', 'licht', 'sterker', 'verstrooit', 'dan', 'rood', 'licht.'];
export const ANSWER_EN = 'Because air scatters blue light more strongly than red light.';
/** Illustrative next-word odds. */
export const CANDIDATES: [string, number][] = [['Omdat', 62], ['De', 17], ['Dat', 9], ['Blauw', 5], ['Door', 3]];

/** Willma paper, Table II: first token after 227.2 ms, of which 31.9 ms is the model itself. */
export const CLOCK = { gateway: 195.3, total: 227.2 };

export const HINT = {
  fibre: { nl: 'Knijp het licht en volg de lijn', en: 'Pinch the light, follow the line' },
  facade: { nl: 'Knijp en trek de gevel omlaag', en: 'Pinch and pull the facade down' },
  rack: { nl: 'Trek de server naar je toe', en: 'Pull the server towards you' },
  lid: { nl: 'Til het deksel op', en: 'Lift the lid' },
  gpu: { nl: 'Trek de GPU eruit', en: 'Pull out the GPU' },
  cooler: { nl: 'Til de koeler op', en: 'Lift off the cooler' },
  die: { nl: 'Breng het licht naar de chip', en: 'Bring the light to the chip' },
  unit: { nl: 'Til een rekenblokje op', en: 'Lift out one tensor unit' },
  slider: { nl: 'Schuif om te rekenen', en: 'Slide to compute' },
  word: { nl: 'Pak het woord en laat het vliegen', en: 'Take the word and let it fly' },
  again: { nl: 'Nog een keer', en: 'Once more' },
};

export const STATION_NAMES: [string, string, string][] = [
  ['Apache', 'de voordeur', 'the front door'],
  ['FastAPI', 'wie ben je? mag dit?', 'who are you? allowed?'],
  ['Kafka', 'berichtenband', 'message conveyor'],
  ['Scheduler', 'welke GPU?', 'which GPU?'],
  ['Slurm', 'start het model', 'starts the model'],
  ['GPU-node', '8 GPU’s', '8 GPUs'],
];

export const CAP = {
  intro: c('227 milliseconden', 'Iemand bij SURF in Amsterdam stelt AI een vraag. Het eerste woord van het antwoord komt na 227 ms: ongeveer één oogknipper. Wij reizen mee.',
    '227 milliseconds', 'Someone at SURF in Amsterdam asks AI a question. The first word of the answer takes 227 ms: about one blink of an eye. We travel along.'),
  fibre: c('Door de glasvezel', 'De vraag wordt licht. De 250 meter naar datacenter AMS17 kost ruim één miljoenste seconde. De klok staat nog op nul.',
    'Into the fibre', 'The question becomes light. The 250 metres to data center AMS17 take about a millionth of a second. The clock still reads zero.'),
  facade: c('73 meter computers', 'Dit is AMS17: een toren voor computers, niet voor mensen. Achter de gevel zitten servers, stroom en koeling.',
    '73 metres of computers', 'This is AMS17: a tower for computers, not for people. Behind the facade are servers, power and cooling.'),
  floor: c('Omhoog', 'Tussen al die servers zoekt de vraag de machines van SURF. De data blijft in Nederland.',
    'Going up', 'Among all these servers, the question finds the SURF machines. The data stays in the Netherlands.'),
  room: c('Willma, de AI-hub', 'Dit platform van SURF draait open AI-modellen voor het Nederlandse onderwijs. Jouw vraag is oranje, die van anderen zijn blauw.',
    'Willma, the AI hub', 'This SURF platform runs open AI models for Dutch education. Your question is amber, everyone else’s are blue.'),
  pipeline: c('Zes haltes', 'Voordeur, controle, berichtenband, planner. Samen kosten ze zo’n 195 ms: het grootste deel van de reis.',
    'Six stops', 'Front door, checks, message conveyor, scheduler. Together they take about 195 ms: most of the journey.'),
  rack: c('De GPU-node', 'In deze server zitten acht GPU’s met elk 96 GB geheugen. Hier woont het taalmodel.',
    'The GPU node', 'This server holds eight GPUs with 96 GB of memory each. The language model lives here.'),
  lid: c('Ware grootte', 'Je bent weer gewoon jezelf: deze server is zo groot als in het echt. Kijk er maar eens in.',
    'Actual size', 'You are back to your normal size, and so is this server. Take a look inside.'),
  bus: c('Eén GPU is genoeg', 'De planner koos één GPU. Het model gpt-oss-120b past er helemaal in. De andere zeven draaien andere modellen of andere vragen.',
    'One GPU is enough', 'The scheduler picked one GPU. The model gpt-oss-120b fits on it entirely. The other seven run other models or other questions.'),
  gpu: c('Jouw GPU', 'Eén kaart, tot 600 watt. Dat is net zoveel als een kleine magnetron.',
    'Your GPU', 'One card, up to 600 watts. That is about as much as a small microwave oven.'),
  cooler: c('Onder de koeler', 'In het midden zit de chip: 92 miljard transistors. Eromheen het geheugen, zo dicht mogelijk bij het rekenwerk.',
    'Under the cooler', 'The chip sits in the middle: 92 billion transistors. Memory surrounds it, as close to the computing as possible.'),
  memory: c('96 GB, bijna vol', 'Elk blokje is 1 GB. Blauw is het model: ruim 60 GB aan getallen. De rest is kladpapier voor lopende gesprekken.',
    '96 GB, almost full', 'Each tile is 1 GB. Blue is the model: over 60 GB of numbers. The rest is scratch paper for ongoing conversations.'),
  batch: c('Samen in de bus', 'vLLM laat veel vragen tegelijk meerijden. Iedereen krijgt eigen bladzijden kladpapier. Oranje is van jou.',
    'Sharing the ride', 'vLLM lets many questions ride together. Each gets its own pages of scratch paper. Amber is yours.'),
  die: c('Op naar de chip', 'De vraag is nu een rij getallen. Klaar om te rekenen.',
    'On to the chip', 'The question is now a row of numbers. Ready to compute.'),
  chip: c('Een stad van silicium', 'Jij bent nu 5 centimeter lang. Elk blauw blok is een rekenkern, 188 in totaal. De plattegrond is een illustratie.',
    'A city of silicon', 'You are now 5 centimetres tall. Every blue block is a compute core, 188 in total. The floor plan is an illustration.'),
  layers: c('36 lagen diep', 'De vraag golft 36 keer door de chip, één keer voor elke laag van het model. In elke laag kijken de woorden naar elkaar.',
    '36 layers deep', 'The question sweeps through the chip 36 times, once for each layer of the model. In every layer, the words look at each other.'),
  unit: c('752 tensor cores', 'De oranje torentjes kunnen maar één ding, maar dat razendsnel: matrices vermenigvuldigen.',
    '752 tensor cores', 'The amber towers can do only one thing, but incredibly fast: multiply matrices.'),
  matIntro: c('Hier is de AI', 'Geen brein, geen magie. Links de woorden als getallen, boven wat het model geleerd heeft.',
    'This is the AI', 'No brain, no magic. On the left the words as numbers, on top what the model has learned.'),
  matSlide: c('Rij maal kolom', 'Vermenigvuldig een rij met een kolom en tel alles op. Dat is één nieuw getal. Jij hebt het tempo in handen.',
    'Row times column', 'Multiply a row by a column and add it all up. That gives one new number. You set the pace.'),
  matMany: c('Vijf miljard keer', 'Voor elk woorddeel gebruikt dit model ruim 5 miljard geleerde getallen. En dan begint het opnieuw voor het volgende.',
    'Five billion times', 'For each piece of a word, this model uses over 5 billion learned numbers. Then it starts again for the next one.'),
  odds: c('Een gokje, maar een goed gokje', 'Uit al dat rekenwerk komt een kans voor elk mogelijk woord. De kansen hier zijn een voorbeeld.',
    'A guess, but a good one', 'All that arithmetic yields a probability for every possible word. The odds here are an example.'),
  word: c('Eén woord', '“Omdat”. Daar deden we het allemaal voor.',
    'One word', '“Omdat”, Dutch for “because”. That is what it was all for.'),
  home: c('227 milliseconden later', 'Het eerste woord is thuis.',
    '227 milliseconds later', 'The first word is home.'),
  stream: c('En nu de rest', 'Voor elk volgend woord begint het rekenen opnieuw. Alleen gaat dat nu veel sneller: de weg is al gebaand.',
    'And now the rest', 'For every next word, the computing starts over. It is much faster now: the path has been cleared.'),
  finale: c('Niet alleen jij', 'In één maand kwamen er 3,5 miljoen vragen binnen: meer dan één per seconde. Op eigen hardware, in Nederland.',
    'Not just you', 'In one month, 3.5 million questions came in: more than one every second. On our own hardware, in the Netherlands.'),
};
