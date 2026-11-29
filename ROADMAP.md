# Roadmap Genesis

## Priorità attuale: Windows 10 e Windows 11

Lo sviluppo e il collaudo attuali riguardano Windows 10 e Windows 11. Verificare su entrambi l’avvio della portable, il login e il recupero immagini da Midjourney, la generazione con OpenRouter, la cernita con ripresa, l’upscale, il keywording e l’esportazione.

Per la funzione proposta **Cull a folder**, usare il selettore cartelle e il Cestino di Windows. Solo un verdetto **Rejected** autorizza lo spostamento. Le immagini **Kept** e **Not judged** restano nella cartella originale. Su volumi dove il Cestino è indisponibile, proporre la sottocartella `_Rejected`. Se lo spostamento fallisce, conservare l’originale e segnalare l’esito.

Il porting su macOS inizierà dopo la stabilizzazione e il collaudo della versione Windows.

## Implementato nei sorgenti Windows

- La stima iniziale è **$0.002 per immagine valutata**. Il riepilogo usa gli addebiti confermati da OpenRouter, compresi gli eventuali tentativi successivi.
- Carbon ha **90 secondi per tentativo**. Dopo due fallimenti tecnici interviene GPT-6.2 Astra con altri 90 secondi. Un dubbio visivo irrisolto lascia l’immagine **Not judged**.
- **Retry Unjudged Images** recupera i controlli mancanti. **Resume Batch** usa prima le immagini salvate e ricalcola quante generarne. Le decisioni manuali restano registrate.
- **Cull a folder** presenta il conteggio prima dell’avvio e controlla i file singolarmente. Conserva verdetti e spostamenti separatamente, così riprovare uno spostamento mantiene il giudizio già ottenuto.
- Il log si scarica da **View Diagnostics → Download Log**. I nuovi lotti lo conservano nel profilo dell’app.

## Genesis 0.1.29

### Riprendere un lotto dopo la ricarica OpenRouter

Il pulsante **Resume batch** riprende i lotti in pausa per crediti esauriti, anche dopo il riavvio di Genesis. Il lotto recupera prima le immagini salvate e i job Midjourney già accettati, conservando i giudizi validi e le esportazioni completate.

### Impostazioni del lotto e costo della cernita

**Choose a theme**, le istruzioni aggiuntive e lo slider precedono le colonne **Midjourney** e **OpenRouter**. Le impostazioni del generatore selezionato compaiono nella sua colonna.

Il totale della cernita appare quando OpenRouter conferma gli addebiti. I dettagli delle verifiche rimangono nei log del lotto.
