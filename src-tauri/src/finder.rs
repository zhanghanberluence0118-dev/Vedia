//! Finder may open a document before a window exists. Keep the intent until
//! the editor accepts or dismisses it. Only the existing open commands read
//! files, after the editor has dealt with unsaved edits and any destination
//! picker. Window drag-and-drop stays on the webview's own event stream.
use crate::timeutil::new_id;
use serde::Serialize;
use std::{collections::VecDeque, path::Path, sync::Mutex};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Issue {
    Multiple,
    Unsupported,
    Overflow,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct PendingDocument {
    id: String,
    path: Option<String>,
    issue: Option<Issue>,
}

fn project_path(path: &Path) -> Result<String, Issue> {
    let text = path.to_str().ok_or(Issue::Unsupported)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(Issue::Unsupported)?;
    let lower = name.to_ascii_lowercase();
    if !path.is_absolute()
        || text.contains('\0')
        || text.ends_with('/')
        || ![".vedia", ".vedia.json", ".vedia.zip"]
            .iter()
            .any(|suffix| lower.len() > suffix.len() && lower.ends_with(suffix))
    {
        return Err(Issue::Unsupported);
    }
    Ok(text.to_owned())
}

#[cfg(feature = "desktop")]
fn selection(urls: &[tauri::Url]) -> Result<String, Issue> {
    let [url] = urls else {
        return Err(Issue::Multiple);
    };
    if url.scheme() != "file"
        || !matches!(url.host_str(), None | Some("localhost"))
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path().starts_with("//")
        || url.path().to_ascii_lowercase().contains("%2f")
    {
        return Err(Issue::Unsupported);
    }
    // Decode once. A filename containing a literal %20, # or + must retain it.
    project_path(&url.to_file_path().map_err(|_| Issue::Unsupported)?)
}

#[derive(Default)]
pub(crate) struct Requests(Mutex<VecDeque<PendingDocument>>);

impl Requests {
    fn offer(&self, result: Result<String, Issue>) {
        let (path, issue) = match result {
            Ok(path) => (Some(path), None),
            Err(issue) => (None, Some(issue)),
        };
        let mut queue = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if queue
            .iter()
            .any(|item| item.path == path && item.issue == issue)
        {
            return;
        }
        // One current request, one waiting, at most one extra notice. Never
        // replace a request during a save prompt or retain an unbounded list.
        let overflow = queue.iter().any(|item| item.issue == Some(Issue::Overflow));
        let full = queue.len() >= 2 + usize::from(overflow);
        if full && overflow {
            return;
        }
        queue.push_back(PendingDocument {
            id: new_id(),
            path: if full { None } else { path },
            issue: if full { Some(Issue::Overflow) } else { issue },
        });
    }

    fn pending(&self) -> Option<PendingDocument> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .front()
            .cloned()
    }

    // A stale listener cannot consume a subsequent document of the same name.
    fn acknowledge(&self, id: &str) -> bool {
        let mut queue = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !queue.front().is_some_and(|item| item.id == id) {
            return false;
        }
        queue.pop_front();
        !queue.is_empty()
    }
}

#[cfg(all(feature = "desktop", target_os = "macos"))]
pub(crate) mod macos {
    use super::{selection, PendingDocument, Requests};
    use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow};

    const MAIN: &str = "main";
    const AVAILABLE: &str = "vedia:open-available";

    pub(crate) fn on_event(app: &AppHandle, event: RunEvent) {
        match event {
            RunEvent::Opened { urls } if !urls.is_empty() => {
                app.state::<Requests>().offer(selection(&urls))
            }
            RunEvent::Ready if app.state::<Requests>().pending().is_some() => {}
            _ => return,
        }
        if let Some(window) = app.get_webview_window(MAIN) {
            let _ = app.show();
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            // Only a wake-up. After installing its listener, the webview
            // also checks for intents that arrived before it was ready.
            let _ = window.emit_to(MAIN, AVAILABLE, ());
        }
    }

    #[tauri::command]
    pub(crate) fn pending_document(
        window: WebviewWindow,
        state: State<'_, Requests>,
    ) -> Option<PendingDocument> {
        if window.label() == MAIN {
            state.pending()
        } else {
            None
        }
    }

    #[tauri::command]
    pub(crate) fn acknowledge_document(
        window: WebviewWindow,
        state: State<'_, Requests>,
        id: String,
    ) {
        if window.label() == MAIN && state.acknowledge(&id) {
            let _ = window.emit_to(MAIN, AVAILABLE, ());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cold_open_is_repeatable_until_acknowledged_and_a_stale_ack_is_harmless() {
        let queue = Requests::default();
        assert!(queue.pending().is_none());
        let path = "/Volumes/硬盘/第 1 集.Vedia.Json";
        queue.offer(Ok(path.into()));
        queue.offer(Ok(path.into()));
        let first = queue.pending().unwrap();
        assert_eq!(
            serde_json::to_value(&first).unwrap(),
            json!({"id":first.id,"path":path,"issue":null})
        );
        assert_eq!(queue.pending().unwrap().id, first.id);
        assert!(!queue.acknowledge("stale"));
        assert!(!queue.acknowledge(&first.id));
        assert!(queue.pending().is_none());
        queue.offer(Ok(path.into()));
        assert!(!queue.acknowledge(&first.id));
        assert_ne!(queue.pending().unwrap().id, first.id);
    }

    #[test]
    fn waiting_document_and_one_overflow_notice_survive_a_busy_editor() {
        let queue = Requests::default();
        for i in 1..1000 {
            queue.offer(Ok(format!("/剪辑/{i}.vedia")));
        }
        for i in 1..=2 {
            let doc = queue.pending().unwrap();
            assert_eq!(doc.path.unwrap(), format!("/剪辑/{i}.vedia"));
            assert!(queue.acknowledge(&doc.id));
        }
        let notice = queue.pending().unwrap();
        assert_eq!(
            serde_json::to_value(&notice).unwrap(),
            json!({"id":notice.id,"path":null,"issue":"overflow"})
        );
        assert!(!queue.acknowledge(&notice.id));
        assert!(queue.pending().is_none());
    }

    #[test]
    fn rejected_selections_never_disclose_a_path() {
        let queue = Requests::default();
        queue.offer(Err(Issue::Multiple));
        queue.offer(Err(Issue::Unsupported));
        for issue in ["multiple", "unsupported"] {
            let error = queue.pending().unwrap();
            assert_eq!(
                serde_json::to_value(&error).unwrap(),
                json!({"id":error.id,"path":null,"issue":issue})
            );
            queue.acknowledge(&error.id);
        }
        assert!(queue.pending().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn association_names_are_specific_and_preserve_spelling() {
        for name in ["/A.VEDIA", "/ 工 程 #1.vedia.JSON", "/tmp/%20.vedia.zip"] {
            assert_eq!(project_path(Path::new(name)).as_deref(), Ok(name));
        }
        for name in [
            "relative.vedia",
            "/A.json",
            "/A.zip",
            "/A.vedia.bak",
            "/dir.vedia/",
            "/a\0b.vedia",
        ] {
            assert_eq!(project_path(Path::new(name)), Err(Issue::Unsupported));
        }
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let types = &config["bundle"]["fileAssociations"];
        assert_eq!(types.as_array().unwrap().len(), 2);
        assert_eq!(types[0]["ext"], json!(["vedia", "vedia.json"]));
        assert_eq!(types[1]["ext"], json!(["vedia.zip"]));
        for t in types.as_array().unwrap() {
            assert!(t["exportedType"]["identifier"]
                .as_str()
                .unwrap()
                .starts_with("dev.vedia.workbench."));
        }
    }

    #[cfg(all(unix, feature = "desktop"))]
    #[test]
    fn finder_decodes_one_local_document_url_exactly_once() {
        use tauri::Url;
        let path = "/Volumes/剪辑 A/#1+片段%20.VEDIA.zip";
        let url = Url::from_file_path(path).unwrap();
        assert_eq!(selection(std::slice::from_ref(&url)).as_deref(), Ok(path));
        assert_eq!(selection(&[url.clone(), url]), Err(Issue::Multiple));
        for other in [
            "https://example.invalid/a.vedia",
            "file://example.invalid/a.vedia",
            "file://127.0.0.1/a.vedia",
            "file:///%2Fexample.invalid/a.vedia",
            "file:///tmp/a.vedia/",
            "file:///tmp/a.vedia?version=1",
            "file:///tmp/a.vedia#x",
            "file:///tmp/%ff.vedia",
            "file:///tmp/%2F.vedia",
            "file:///tmp/%00.vedia",
        ] {
            assert_eq!(
                selection(&[Url::parse(other).unwrap()]),
                Err(Issue::Unsupported),
                "{other}"
            );
        }
    }
}
