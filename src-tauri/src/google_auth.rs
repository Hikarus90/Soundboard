//! Google sign-in through the user's normal web browser.
//!
//! Google blocks (or makes unreliable) sign-in pages inside embedded web
//! views, so the desktop app uses the standard flow for installed apps
//! (RFC 8252): open the system browser, receive the answer on a temporary
//! local address (http://127.0.0.1:<random port>), exchange the code with
//! PKCE. The resulting Google ID token is handed to Firebase in the web view
//! (`signInWithCredential`), so the account and cloud data are the same as on
//! the website and the phone.
//!
//! Needs an OAuth client of type "Desktop app" in the same Google Cloud
//! project as Firebase. Its ID and secret are read at compile time from the
//! HIKASOUND_GOOGLE_CLIENT_ID / HIKASOUND_GOOGLE_CLIENT_SECRET environment
//! variables (GitHub Actions secrets). Google documents that the secret of a
//! desktop client is not confidential; it is kept out of the repository only
//! to avoid automated leak scanners.

use std::time::Duration;

use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Notify;

const CLIENT_ID: Option<&str> = option_env!("HIKASOUND_GOOGLE_CLIENT_ID");
const CLIENT_SECRET: Option<&str> = option_env!("HIKASOUND_GOOGLE_CLIENT_SECRET");
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

static CANCEL: Notify = Notify::const_new();

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleTokens {
    pub id_token: String,
    pub access_token: String,
}

fn random_b64(len: usize) -> Result<String, String> {
    let mut buf = vec![0u8; len];
    getrandom::fill(&mut buf).map_err(|e| format!("Generatore casuale non disponibile: {e}"))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buf))
}

pub fn pkce_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Extracts `key` from the query string of an HTTP request line.
pub fn query_param(request_line: &str, key: &str) -> Option<String> {
    let target = request_line.split_whitespace().nth(1)?;
    let query = target.split_once('?')?.1;
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (k == key).then(|| crate::youtube::percent_decode(&v.replace('+', " ")))
    })
}

const PAGE_OK: &str = "<!doctype html><html lang=\"it\"><meta charset=\"utf-8\"><title>HikaSound</title>\
<body style=\"font-family:system-ui;background:#0b0d11;color:#e4e4e7;display:grid;place-items:center;height:100vh;margin:0\">\
<div style=\"text-align:center\"><h1 style=\"color:#f97316\">Accesso completato ✓</h1>\
<p>Puoi chiudere questa scheda e tornare su HikaSound.</p></div></body></html>";

const PAGE_ERR: &str = "<!doctype html><html lang=\"it\"><meta charset=\"utf-8\"><title>HikaSound</title>\
<body style=\"font-family:system-ui;background:#0b0d11;color:#e4e4e7;display:grid;place-items:center;height:100vh;margin:0\">\
<div style=\"text-align:center\"><h1 style=\"color:#f43f5e\">Accesso non completato</h1>\
<p>Torna su HikaSound e riprova.</p></div></body></html>";

async fn respond(stream: &mut tokio::net::TcpStream, body: &str) {
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Waits for Google's redirect; ignores unrelated requests such as /favicon.ico.
async fn wait_for_code(listener: &TcpListener, state: &str) -> Result<String, String> {
    loop {
        let (mut stream, _) = listener
            .accept()
            .await
            .map_err(|e| format!("Errore di rete locale: {e}"))?;
        let mut buf = vec![0u8; 8192];
        let mut read = 0;
        while read < buf.len() {
            match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf[read..])).await {
                Ok(Ok(0)) | Err(_) => break,
                Ok(Ok(n)) => {
                    read += n;
                    if buf[..read].windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                }
                Ok(Err(_)) => break,
            }
        }
        let text = String::from_utf8_lossy(&buf[..read]).to_string();
        let line = text.lines().next().unwrap_or("");

        if let Some(err) = query_param(line, "error") {
            respond(&mut stream, PAGE_ERR).await;
            return Err(if err == "access_denied" {
                "Accesso annullato.".into()
            } else {
                format!("Google ha rifiutato l'accesso ({err}).")
            });
        }
        let Some(code) = query_param(line, "code") else {
            respond(&mut stream, "").await;
            continue;
        };
        if query_param(line, "state").as_deref() != Some(state) {
            respond(&mut stream, PAGE_ERR).await;
            return Err("Risposta di accesso non valida. Riprova.".into());
        }
        respond(&mut stream, PAGE_OK).await;
        return Ok(code);
    }
}

pub fn is_configured() -> bool {
    CLIENT_ID.is_some_and(|s| !s.is_empty()) && CLIENT_SECRET.is_some_and(|s| !s.is_empty())
}

#[tauri::command]
pub fn google_login_available() -> bool {
    is_configured()
}

#[tauri::command]
pub fn google_login_cancel() {
    CANCEL.notify_waiters();
}

#[tauri::command]
pub async fn google_login(app: AppHandle) -> Result<GoogleTokens, String> {
    let (Some(client_id), Some(client_secret)) = (CLIENT_ID, CLIENT_SECRET) else {
        return Err("Accesso Google non configurato in questa versione dell'app.".into());
    };

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Impossibile preparare l'accesso: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Impossibile preparare l'accesso: {e}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    let verifier = random_b64(48)?;
    let state = random_b64(24)?;

    let auth_url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code\
         &scope={}&code_challenge={}&code_challenge_method=S256&state={}&prompt=select_account",
        url_encode(client_id),
        url_encode(&redirect_uri),
        url_encode("openid email profile"),
        pkce_challenge(&verifier),
        url_encode(&state),
    );

    #[allow(deprecated)]
    {
        use tauri_plugin_shell::ShellExt;
        app.shell()
            .open(&auth_url, None)
            .map_err(|e| format!("Impossibile aprire il browser: {e}"))?;
    }

    let code = tokio::select! {
        r = tokio::time::timeout(LOGIN_TIMEOUT, wait_for_code(&listener, &state)) => {
            r.map_err(|_| "Tempo scaduto: l'accesso non è stato completato.".to_string())??
        }
        _ = CANCEL.notified() => return Err("Accesso annullato.".into()),
    };
    drop(listener);

    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.set_focus();
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("code", code.as_str()),
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("redirect_uri", redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("Connessione a Google non riuscita: {e}"))?;
    let status = res.status();
    let body = res
        .bytes()
        .await
        .map_err(|_| "Risposta di Google non valida.".to_string())?;
    let json: serde_json::Value =
        serde_json::from_slice(&body).map_err(|_| "Risposta di Google non valida.".to_string())?;
    if !status.is_success() {
        let detail = json
            .get("error_description")
            .or_else(|| json.get("error"))
            .and_then(|v| v.as_str())
            .unwrap_or("errore sconosciuto");
        return Err(format!("Google ha rifiutato l'accesso: {detail}"));
    }
    let field = |k: &str| json.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let tokens = GoogleTokens {
        id_token: field("id_token"),
        access_token: field("access_token"),
    };
    if tokens.id_token.is_empty() {
        return Err("Google non ha restituito i dati dell'account.".into());
    }
    Ok(tokens)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn parses_redirect_query() {
        let line = "GET /?state=ab%2Bc&code=4%2F0AX-y&scope=email+openid HTTP/1.1";
        assert_eq!(query_param(line, "code").as_deref(), Some("4/0AX-y"));
        assert_eq!(query_param(line, "state").as_deref(), Some("ab+c"));
        assert_eq!(query_param(line, "scope").as_deref(), Some("email openid"));
        assert_eq!(query_param("GET /favicon.ico HTTP/1.1", "code"), None);
    }

    #[test]
    fn encodes_url_components() {
        assert_eq!(url_encode("http://127.0.0.1:5"), "http%3A%2F%2F127.0.0.1%3A5");
        assert_eq!(url_encode("openid email"), "openid%20email");
    }
}
