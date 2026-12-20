# HikaSound per Windows: guida passo passo

Questa guida ti accompagna, un clic alla volta, dall'installazione del programma
fino al primo suono fatto sentire ai tuoi amici in una chiamata Discord.

Quasi tutto va fatto **una volta sola**. Tempo totale: circa 20 minuti.

---

## Come funziona (in breve)

Discord "sente" solo un microfono. Per fargli sentire anche i suoni della
soundboard si usa un **cavo audio virtuale** (VB-Cable): un microfono finto,
gratuito, che si installa come un normale programma.

```
Il tuo microfono vero ──┐
                        ├──► HikaSound ──► CABLE Input ══► CABLE Output ──► Discord
I suoni della soundboard┘                 (cavo virtuale)
```

Su Discord sceglierai come microfono **CABLE Output**. HikaSound ci manda
dentro sia la tua voce sia i suoni, così i tuoi amici sentono entrambi.

---

## Parte 1 · Scaricare e installare HikaSound

1. Apri il link della compilazione che ti ho indicato in chat (inizia con
   `https://github.com/Hikarus90/Soundboard/actions/runs/...`).
   Se GitHub te lo chiede, accedi con il tuo account.
2. Scorri la pagina fino alla sezione **Artifacts** (in fondo).
3. Clicca su **HikaSound-Windows-Installers**. Parte il download di un file `.zip`.
4. Apri la cartella **Download** del tuo PC, fai **clic destro** sul file
   `HikaSound-Windows-Installers.zip` e scegli **Estrai tutto…**, poi **Estrai**.
5. Nella cartella che si apre, fai **doppio clic** sul file che finisce con
   **`_x64-setup.exe`** (ignora il file `.msi`: serve solo alle aziende).
6. Windows potrebbe mostrare una finestra blu **"PC protetto da Windows"**.
   È normale per i programmi nuovi non ancora "firmati":
   - clicca su **Ulteriori informazioni**;
   - poi sul pulsante **Esegui comunque**.
7. Nell'installazione clicca **Avanti** e poi **Installa**, quindi **Fine**.
   HikaSound si apre e trovi la sua icona nel menu Start.

---

## Parte 2 · Installare il cavo virtuale VB-Cable (una volta sola)

1. Apri il browser e vai su **https://vb-audio.com/Cable/**
2. Clicca sul pulsante **Download** accanto a "VB-CABLE Driver Pack" (la
   versione per Windows).
3. Apri la cartella **Download**, fai **clic destro** sul file `.zip`
   appena scaricato (il nome inizia con `VBCABLE_Driver_Pack`) e scegli
   **Estrai tutto…**, poi **Estrai**.
4. Nella cartella estratta, fai **clic destro** su **`VBCABLE_Setup_x64.exe`**
   e scegli **Esegui come amministratore**. A "Vuoi consentire…?" rispondi **Sì**.
5. Clicca il grande pulsante **Install Driver**, poi **Installa** se Windows
   chiede conferma.
6. Alla fine clicca **OK** e **riavvia il PC** (Start → icona di accensione →
   **Riavvia**).

---

## Parte 3 · Configurare Discord (una volta sola)

1. Apri **Discord**.
2. In basso a sinistra, accanto al tuo nome, clicca l'**ingranaggio**
   (Impostazioni utente).
3. Nella colonna di sinistra clicca **Voce e video**.
4. Alla voce **Dispositivo di ingresso** scegli
   **CABLE Output (VB-Audio Virtual Cable)**.
5. Alla voce **Dispositivo di uscita** lascia le tue cuffie/casse di sempre.
6. Più in basso:
   - **Soppressione del rumore**: scegli **Nessuno** (altrimenti Discord
     cancella i suoni pensando che siano rumore);
   - **Cancellazione dell'eco**: **disattivata**;
   - **Determina automaticamente la sensibilità di ingresso**: **disattivata**,
     e sposta la barra della sensibilità quasi tutta a **sinistra**.
7. Chiudi le impostazioni con il tasto **Esc**.

---

## Parte 4 · Collegare HikaSound al cavo (una volta sola)

1. Apri **HikaSound**.
2. Clicca **Connect Discord** / **Collega Discord**.
3. Nella scheda **Setup Rapido**, sezione **Opzione 2 · Chiamata Vocale Live**:
   - se compare **Trovato: CABLE Input**, clicca **Collega subito**;
   - altrimenti clicca **Rileva dispositivi audio** e poi scegli
     **CABLE Input (VB-Audio Virtual Cable)** come uscita.
4. Sempre lì, in **Parla su Discord mentre usi i suoni**:
   - clicca **Attiva microfono**;
   - se Windows chiede il permesso per il microfono, clicca **Consenti**;
   - in **Scegli microfono fisico** seleziona il tuo **microfono vero**
     (le cuffie o il microfono che usi di solito, **non** "CABLE").
5. Attiva **Senti suoni anche in cuffia** se vuoi sentire anche tu i suoni.
6. Premi **Test Audio su Discord**: entra in un canale vocale con un amico e
   chiedigli se sente il suono.

HikaSound ricorda queste scelte: dalla prossima volta basta aprirlo.

---

## Parte 5 · Accesso con Google (una volta sola, solo tu come sviluppatore)

Per salvare i suoni nel tuo account, Google deve "fidarsi" della versione
desktop. Va fatto una sola volta, da te, sul progetto Firebase dell'app.

1. Vai su **https://console.firebase.google.com** e accedi con lo stesso
   account Google che usi su Google AI Studio.
2. Clicca sul progetto **gen-lang-client-0975662324**.
3. Nella colonna di sinistra clicca **Build** (o **Crea**) → **Authentication**.
4. In alto clicca la scheda **Settings** (Impostazioni).
5. A sinistra clicca **Authorized domains** (Domini autorizzati).
6. Clicca **Add domain** (Aggiungi dominio), scrivi esattamente
   `tauri.localhost` e clicca **Add** (Aggiungi).

Se il progetto non compare nella lista, scrivimelo: troveremo un'altra strada.

---

## Parte 6 · Creare un suono da YouTube

1. In HikaSound clicca **YouTube Clipper**.
2. Incolla il link del video (es. `https://www.youtube.com/watch?v=...`) e
   clicca **Carica Traccia**.
   - **La prima volta** il programma scarica il suo "motore YouTube" (circa
     25 MB): attendi qualche decina di secondi.
3. Trascina le maniglie sulla forma d'onda per scegliere l'inizio e la fine
   della frase (massimo 45 secondi), ascolta l'anteprima e premi **Salva**.
4. Il nuovo pulsante compare nella tua soundboard: cliccalo durante la chiamata.

---

## Problemi comuni

| Problema | Soluzione |
| --- | --- |
| Gli amici non sentono i suoni | In Discord il dispositivo di ingresso deve essere **CABLE Output**; in HikaSound l'uscita deve essere **CABLE Input**. Controlla anche che la soppressione del rumore di Discord sia su **Nessuno**. |
| Gli amici sentono i suoni ma non la mia voce | In HikaSound, Parte 4 punto 4: attiva il microfono e scegli quello **vero**. |
| Sento un'eco infinita | Hai scelto "CABLE" come microfono fisico in HikaSound: scegli il microfono vero. |
| "YouTube ha chiesto una verifica anti-bot" | Aspetta qualche minuto e riprova: il programma si aggiorna da solo. |
| "Connessione a YouTube non riuscita" | Controlla internet; se usi un antivirus, consenti a HikaSound di usare la rete. |
| Il pulsante "Accedi con Google" non fa nulla o dà errore | Esegui la Parte 5. |
