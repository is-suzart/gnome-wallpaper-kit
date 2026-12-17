use std::fs::{self, File};
use std::io::{self, BufReader};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};

use crate::model::Session;

#[derive(serde::Deserialize)]
struct Snapshot {
    version: u32,
    session: Session,
}

#[derive(serde::Serialize)]
struct SnapshotRef<'a> {
    version: u32,
    session: &'a Session,
}

pub struct Storage {
    path: PathBuf,
}

impl Storage {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join("bocchi-notes").join("session.json"),
        }
    }

    pub fn load(&self) -> io::Result<Session> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Session::default()),
            Err(error) => return Err(error),
        };
        let snapshot: Snapshot = serde_json::from_reader(BufReader::new(file))?;
        if snapshot.version != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "versão de notas desconhecida",
            ));
        }
        let mut session = snapshot.session;
        session.normalize();
        Ok(session)
    }

    pub fn save(&self, session: &Session) -> io::Result<()> {
        let directory = self.path.parent().expect("session path has a parent");
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(directory)?;
        let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
        serde_json::to_writer(
            temporary.as_file_mut(),
            &SnapshotRef {
                version: 1,
                session,
            },
        )?;
        temporary.as_file().sync_all()?;
        temporary.persist(&self.path)?;
        File::open(directory)?.sync_all()
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}
