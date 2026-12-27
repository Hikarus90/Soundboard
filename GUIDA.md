# HikaSound per Windows: guida passo passo

La guida ha tre parti:

- **Parte A – Solo tu, una volta sola** (circa 10 minuti): attivi l'accesso con
  Google per la versione PC. Serve perché Google deve "riconoscere" il programma.
- **Parte B – Chiunque usi l'app** (circa 3 minuti): installare, accedere e
  collegare Discord con un clic.
- **Parte C – Solo tu, una volta sola** (circa 3 minuti): attivi gli
  aggiornamenti automatici, così i tuoi amici non devono più riscaricare nulla.

I tuoi suoni restano salvati nel cloud con il tuo account Google: li vedi
uguali sul PC, sul sito e sul telefono.

---

## Parte A · Attivare l'accesso con Google (solo tu, una volta sola)

### A1. Creare la "chiave" per l'app desktop su Google Cloud

1. Apri questo indirizzo (accedi con lo stesso account Google di AI Studio):
   **https://console.cloud.google.com/auth/clients?project=gen-lang-client-0975662324**
2. Se compare la scritta *"Google Auth Platform not configured yet"* con il
   pulsante **Get started** (Inizia):
   - clicca **Get started**;
   - **App name**: scrivi `HikaSound`; **User support email**: scegli la tua
     email; clicca **Next**;
   - **Audience**: scegli **External**; clicca **Next**;
   - **Contact information**: scrivi la tua email; clicca **Next**;
   - spunta la casella di accettazione e clicca **Continue**, poi **Create**.
3. Ora sei nella pagina **Clients**. Clicca **+ Create client**
   (Crea client) in alto.
4. In **Application type** (Tipo di applicazione) scegli **Desktop app**.
5. In **Name** scrivi `HikaSound Desktop` e clicca **Create**.
6. Si apre una finestra con **Client ID** e **Client secret**.
   **Non chiuderla**: ti servono nel passo A3. (Se la chiudi per sbaglio,
   clicca sul nome `HikaSound Desktop` nella lista e li ritrovi.)

### A2. Permettere l'accesso a te e ai tuoi amici

L'app parte in modalità **Test**: possono accedere solo gli indirizzi Gmail
che inserisci in un elenco (fino a 100). Per un gruppo di amici basta così.

1. Apri **https://console.cloud.google.com/auth/audience?project=gen-lang-client-0975662324**
   (pagina **Pubblico**).
2. In fondo, sotto **Utenti di prova**, clicca **+ Add users**.
3. A destra si apre un riquadro: scrivi il **tuo indirizzo Gmail** (quello con
   cui accederai a HikaSound) e premi **Invio**. Aggiungi allo stesso modo
   gli indirizzi Gmail dei tuoi amici.
4. Clicca **Salva**.

Per aggiungere un amico in futuro ripeti i passi 1–4. Quando vorrai aprire
l'app a tutti (pulsante **Pubblica app**), prima andrà completata la pagina
**Branding**: lo faremo insieme.

### A3. Salvare la chiave su GitHub, al sicuro

La chiave **non va scritta in chat**: la metti nei "Secrets" di GitHub, dove
nessuno la può leggere, e GitHub la inserisce da solo nel programma.

1. Apri **https://github.com/Hikarus90/Soundboard/settings/secrets/actions**
2. Clicca il pulsante verde **New repository secret**.
3. In **Name** scrivi esattamente: `HIKASOUND_GOOGLE_CLIENT_ID`
4. In **Secret** incolla il **Client ID** (dalla finestra del passo A1.6,
   clicca l'iconcina di copia accanto) e clicca **Add secret**.
5. Clicca di nuovo **New repository secret**.
6. In **Name** scrivi esattamente: `HIKASOUND_GOOGLE_CLIENT_SECRET`
7. In **Secret** incolla il **Client secret** e clicca **Add secret**.
8. Scrivimi in chat "fatto": creo io la nuova versione dell'installer.

---

## Parte B · Installare e usare HikaSound

### B1. Installare

1. Apri **https://github.com/Hikarus90/Soundboard/releases/latest/download/HikaSound-Setup.exe**
   (è sempre l'ultima versione: è il link da mandare ai tuoi amici).
   Il file si scarica nella cartella **Download**.
2. Doppio clic su **HikaSound-Setup.exe**.
3. Se compare **"PC protetto da Windows"**: clicca **Ulteriori informazioni**
   e poi **Esegui comunque**.
4. **Avanti** → **Installa** → **Fine**.

Da qui in poi non serve più riscaricare nulla: quando esce una versione
nuova, all'avvio di HikaSound compare una striscia verde **"È disponibile una
nuova versione"**. Clicca **Aggiorna ora**: l'app si chiude, si aggiorna e si
riapre da sola.

> Se avevi già installato la versione precedente, installa sopra senza
> problemi: i dati non si perdono.

### B2. Accedere con Google

1. In HikaSound clicca **Accedi con Google** in alto a destra.
2. Si apre il tuo browser (Chrome, Edge…): scegli il tuo account Google.
3. Quando il browser dice **"Accesso completato"**, chiudi la scheda e torna
   su HikaSound: sei dentro, con tutti i suoni salvati nel cloud.

### B3. Collegare Discord (un clic)

1. In HikaSound clicca **Connect Discord** / **Collega Discord**.
2. Nel riquadro blu **Configurazione automatica** clicca
   **Configura Discord automaticamente**.
3. Rispondi alle richieste che compaiono:
   - permesso per il **microfono** → **Consenti**;
   - *"Vuoi consentire a questa app di apportare modifiche?"* → **Sì**
     (serve a installare il cavo audio virtuale, solo la prima volta);
   - se Windows chiede *"Installare il software di questo dispositivo?"* →
     **Installa**.
4. Quando compare **Attivo** ✓ hai finito. Senti un suono di prova.

**Cosa ha fatto il pulsante:** ha installato il cavo virtuale VB-Cable, ha
collegato il tuo microfono vero e i suoni al cavo, e ha detto a Windows di
usare il cavo come microfono. Discord, che di serie usa il microfono di
Windows, sente quindi **la tua voce + i suoni**. Quando chiudi HikaSound,
il microfono di Windows torna com'era; quando lo riapri, si ricollega da solo.

### B4. Ultimo controllo in Discord (una volta sola)

1. In Discord clicca l'**ingranaggio** in basso a sinistra → **Voce e video**.
2. **Dispositivo di ingresso**: deve essere **Default** (Predefinito).
3. **Soppressione del rumore**: scegli **Nessuno** (altrimenti Discord
   cancella i suoni pensando che siano rumore).
4. Lascia **attivi** "Cancellazione dell'eco" e "Determina automaticamente
   la sensibilità di ingresso".

---

## Parte C · Attivare gli aggiornamenti automatici (solo tu, una volta sola)

Ogni aggiornamento è "firmato" con una chiave segreta, così l'app dei tuoi
amici accetta solo aggiornamenti che vengono da te. Ti ho mandato in chat il
file **hikasound-updater-key.txt**: va messo nei "Secrets" di GitHub, come la
chiave di Google.

1. Apri il file **hikasound-updater-key.txt** che ti ho mandato (si apre come
   testo: è una lunga riga di lettere e numeri).
2. Seleziona **tutto** il testo (Ctrl+A) e copialo (Ctrl+C).
3. Apri **https://github.com/Hikarus90/Soundboard/settings/secrets/actions**
4. Clicca il pulsante verde **New repository secret**.
5. In **Name** scrivi esattamente: `TAURI_SIGNING_PRIVATE_KEY`
6. In **Secret** incolla il testo (Ctrl+V) e clicca **Add secret**.
7. **Salva una copia del file** in un posto sicuro (per esempio Google Drive,
   in una cartella privata). Non mandarlo a nessuno. Se lo perdi, le app già
   installate non potranno più aggiornarsi da sole e andranno reinstallate a
   mano una volta.
8. Scrivimi in chat "fatto": pubblico io la prima versione con gli
   aggiornamenti automatici.

### Come esce una nuova versione

Tu mi chiedi una modifica; io la preparo, alzo il numero di versione e
pubblico la versione su GitHub. Al prossimo avvio, l'app dei tuoi amici
propone l'aggiornamento. Tu non devi fare niente.

---

## Creare un suono da YouTube

1. Clicca **YouTube Clipper**, incolla il link del video, clicca **Carica Traccia**.
2. Scegli inizio e fine della frase (massimo 45 secondi), ascolta l'anteprima,
   premi **Salva**. Il pulsante compare nella soundboard ed è salvato nel cloud.

---

## Problemi comuni

| Problema | Soluzione |
| --- | --- |
| "Accesso Google non configurato in questa versione" | Manca la Parte A, oppure stai usando un installer creato prima. Scarica quello nuovo. |
| Il browser dice "Accesso bloccato: l'app non ha completato la procedura di verifica" | L'indirizzo Gmail non è tra gli utenti di prova: aggiungilo (Parte A2). |
| Compare "Google non ha verificato questa app" | È normale in modalità Test: clicca **Continua**. |
| Dopo l'accesso compare un errore con "API key" o "referer" | Scrivimelo in chat con il testo esatto. |
| Gli amici non sentono nulla | Controlla la Parte B4. Poi in HikaSound premi **Disattiva** e di nuovo **Configura Discord automaticamente**. |
| Gli amici sentono la voce a scatti, metallica o in ritardo | Aggiorna HikaSound all'ultima versione. In HikaSound → Collega Discord → Regolazioni audio, lascia spento il "Noise Gate". In Discord controlla la Parte B4. |
| Sento un'eco | In Discord il dispositivo di uscita deve essere le tue cuffie, non "CABLE". |
| "Il cavo virtuale non è ancora visibile" | Riavvia il PC e premi di nuovo il pulsante. |
| Il microfono non funziona in altri programmi dopo un crash | Riapri HikaSound e chiudilo: rimette a posto il microfono di Windows. |
