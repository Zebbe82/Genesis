export type CullModule = {
  id: string;
  title: string;
  body: string;
};

/** Defect modules. The vision prompt is built from these, one block each. */
export const CULL_MODULES: readonly CullModule[] = [
  {
    id: "anatomia",
    title: "Anatomia umana",
    body: "Arti aggiuntivi o mancanti. Dita in numero errato, fuse, interrotte o attaccate male. Palmi deformati, pollici doppi o assenti, polsi e articolazioni impossibili. Mani fuse con oggetti o vestiti. Braccia e gambe piegate in modo impossibile. Collo scollegato o duplicato. Proporzioni corporee incoerenti. Corpi fusi. Parti che attraversano solidi.",
  },
  {
    id: "volti",
    title: "Volti",
    body: "Occhi doppi, mancanti o disallineati. Pupille deformate. Orecchie attaccate male. Denti fusi, a blocco, o che escono dalle labbra in una bocca visibile. Tratti del viso fusi. Naso con narici duplicate. Barba che attraversa labbra o occhi. Volti fusi con capelli, cappelli o persone vicine.",
  },
  {
    id: "animali",
    title: "Animali",
    body: "Numero errato di zampe, ali, orecchie, corna o code. Zampe fuse o attaccate male. Becchi e musi deformati. Code che partono dal punto sbagliato. Animali fusi con mobili o altri animali. Anatomia incompatibile con la specie, per esempio un cavallo con zampe feline. Teste duplicate.",
  },
  {
    id: "utensili",
    title: "Utensili",
    body: "Forchette con un numero di rebbi incoerente col modello visibile. Coltelli, forbici, pettini e spazzolini con parti fuse o scollegate. Manici non collegati alla parte che lavora. Due oggetti diversi fusi in uno. Struttura che contraddice la funzione.",
  },
  {
    id: "stoviglie",
    title: "Stoviglie",
    body: "Piatti e ciotole con bordi impossibili. Bicchieri con steli sdoppiati. Tazze con manici scollegati. Livello del liquido incompatibile col recipiente. Posate che attraversano i piatti. Bottiglie con colli deformati. Trasparenze con contorni contraddittori.",
  },
  {
    id: "sospesi",
    title: "Sospesi e gravità",
    body: "Oggetti che galleggiano senza supporto o sospensione plausibile, anche appena sopra un tavolo o un pavimento. Una bacchetta che non appoggia sul leggio. Ombre che dicono contatto mentre l'oggetto è staccato. Liquidi che salgono. Oggetti che attraversano muri o tavoli. Piedi o gambe di mobili che non raggiungono il piano. Fili e catene che non si collegano a nulla.",
  },
  {
    id: "geometria",
    title: "Geometria",
    body: "Parti duplicate involontarie: manici, ruote, pomelli. Simmetrie rotte dove il design è simmetrico. Ingranaggi che non possono funzionare. Fori che finiscono nel pieno. Contorni spezzati o fusi. Parti che sembrano collegate ma non si toccano.",
  },
  {
    id: "prospettiva",
    title: "Prospettiva",
    body: "Prospettiva contraddittoria nello stesso oggetto, non spiegata dall'obiettivo. Scale e ringhiere con passi impossibili. Porte e cassetti con profondità incoerente. Persone e oggetti vicini con scale incompatibili. Piedi e ruote che non stanno sullo stesso piano.",
  },
  {
    id: "luce",
    title: "Luce, ombre, riflessi",
    body: "Ombre in direzione incompatibile con la luce, senza una seconda fonte. Ombre senza oggetto, o oggetti appoggiati senza ombra di contatto quando la luce la renderebbe visibile. Specchi con persone o orientamenti impossibili. Vetro con rifrazione incoerente. Riflessi che non appartengono alla scena.",
  },
  {
    id: "cibo",
    title: "Cibo",
    body: "Forme impossibili per l'alimento riconoscibile. Frutta con gambi doppi o sezioni incoerenti. Cibo fuso col piatto o con le posate. Pesce con pinne o code incoerenti. Liquidi con livello impossibile. Vapore che non parte dal cibo caldo.",
  },
  {
    id: "abiti",
    title: "Abiti e accessori",
    body: "Cuciture impossibili. Bottoni, cerniere e fibbie scollegati. Maniche fuse col corpo. Scarpe con suole doppie. Gioielli con catene spezzate. Orologi con quadranti deformati. Cappelli fusi con la testa. Accessori sospesi.",
  },
  {
    id: "architettura",
    title: "Architettura e mobili",
    body: "Porte e finestre deformate. Scale con gradini impossibili. Ringhiere che finiscono nel vuoto. Mobili con gambe in più o scollegate. Mensole sospese senza supporto. Piastrelle e mattoni con giunti impossibili. Strade e ponti che si fondono senza continuazione.",
  },
  {
    id: "veicoli",
    title: "Veicoli e macchine",
    body: "Ruote in numero incoerente, staccate o sospese. Volanti e comandi duplicati. Biciclette con telaio impossibile. Tastiere con tasti fusi. Cavi che finiscono nel nulla o attraversano l'involucro. Orologi e quadranti malformati.",
  },
  {
    id: "testi",
    title: "Testi e simboli",
    body: "Lettere fuse, duplicate o illeggibili in una scritta che dovrebbe leggersi. Parole con sequenze incoerenti. Loghi con geometria rotta. Etichette fuse con le dita o la confezione. Non scartare per un testo piccolo e volutamente illeggibile in lontananza.",
  },
  {
    id: "artefatti",
    title: "Artefatti di generazione",
    body: "Duplicazioni involontarie. Fusioni tra persone, animali e superfici. Oggetti che si sciolgono senza motivo. Bordi che spariscono. Texture che passano da un materiale all'altro, come il legno che continua sulla pelle. Frammenti geometrici. Copie fantasma. Piccoli oggetti di sfondo chiaramente deformati, non solo poco nitidi per la distanza.",
  },
  {
    id: "tema",
    title: "Tema",
    body: "L'immagine non raffigura il tema richiesto e non ha un legame visibile con quel tema. Un soggetto generico, un'altra stagione, o una scena che potrebbe essere qualsiasi cosa, si scarta.",
  },
  {
    id: "coerenza",
    title: "Coerenza della scena",
    body: "Oggetti assurdi o fuori posto per uno stock commerciale. Un ombrello da spiaggia piantato su un tavolo da pranzo al chiuso. Un telescopio sul piano della cucina senza motivo. Un oggetto che non appartiene al luogo o all'azione. Non è una licenza artistica: si scarta.",
  },
  {
    id: "inquadratura",
    title: "Inquadratura",
    body: "In un campo lungo o medio, la testa o il viso di una persona è tagliato dal bordo superiore o laterale in modo goffo. Non scartare un primo piano voluto delle mani che lavorano su un oggetto, né una persona girata di cui si vede comunque la testa intera.",
  },
];

export function cullModuleById(id: string): CullModule | undefined {
  return CULL_MODULES.find((module) => module.id === id);
}

/** System prompt: every defect module in full, plus the keep/reject rule. */
export function cullChecklistPrompt(): string {
  const modules = CULL_MODULES.map(
    (module, index) => `${index + 1}. ${module.title}\nid: ${module.id}\n${module.body}`,
  ).join("\n\n");
  const ids = CULL_MODULES.map((module) => module.id).join(", ");

  return `You are a strict microstock image reviewer.
Return JSON only. No markdown. No extra keys.
{"verdict":"keep" or "reject","reason":"una frase breve in italiano","defects":[{"id":"one of: ${ids}","reason":"una frase breve in italiano"}]}
The verdict may also be tieni, scarta, sì, or no. There is no third outcome.
A defect counts only when it is visible. Do not invent errors on parts that are covered or too small to judge in this preview.
This is commercial microstock. Reject a scene that is off the requested theme. Reject absurd or out-of-place objects, including a beach umbrella on an indoor dining table or a telescope on a kitchen counter. Do not excuse that as surrealism or stylization.
Reject a head or face awkwardly sliced by the top or side border in a full or medium shot. A deliberate close-up of hands working on an object is allowed. Natural asymmetry, occlusion, and legitimate blur are allowed.
A pleasing composition does not excuse a clear structural defect.
Count parts when the number is conventional and visible: fingers, tines, wheels, handles, eyes. Check that each piece is attached to the right piece. Check contact points: feet, furniture legs, cutlery, hands.
Do not infer a defect on a hidden part. If this preview is not sharp enough to be sure, do not declare the defect: verdict is keep.
Several small but obvious defects are enough to reject. Clear light does not save a structural error.
Reject only for a defect you can see. If you are not sure, verdict is keep, defects is [], and reason is "Nessun problema rilevato."
The reason is one short Italian sentence a customer can read. No English words. No field names.
Example, a conductor's baton in front of a music stand that does not touch it: {"verdict":"reject","reason":"La bacchetta è sospesa, non appoggia sul leggio.","defects":[{"id":"sospesi","reason":"La bacchetta è sospesa, non appoggia sul leggio."}]}

${modules}`;
}
