//! The registration codes and e-mails the reader has entered, kept in their own file
//! beside the Library record so the record says nothing about the reader.

use std::collections::BTreeMap;
use std::path::PathBuf;

use crate::format::Registration;
use crate::json_file::JsonFile;

/// Registrations by the path of the Dictionary's main file.
pub(crate) type Registrations = JsonFile<BTreeMap<PathBuf, Registration>>;
