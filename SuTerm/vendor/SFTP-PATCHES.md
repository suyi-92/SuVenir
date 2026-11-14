# SFTP dependency patches

Sources are the unmodified crates.io releases `openssh-sftp-protocol 0.26.0`
and `ssh_format 0.14.1` (MIT; each directory retains its upstream license,
manifest and source identity). Cargo patches these exact versions locally.

* `openssh-sftp-protocol/src/response.rs`: NAME counts are capped at 4096;
  entries reserve fallibly after successful parsing instead of trusting a
  remote count for initial allocation. NAME filenames decode as bounded raw
  byte strings before UTF-8 conversion; invalid names retain their bytes in
  `invalid_filename` and receive an unusable NUL path sentinel. Directory scans
  can report one incompatible name while retaining valid siblings. REALPATH
  cannot accept the sentinel as a POSIX absolute path.
* `ssh_format/src/de.rs`: a split byte/string value grows fallibly only by
  bytes actually present. A small truncated input cannot allocate its declared
  multi-gigabyte length before reporting EOF. Borrowed contiguous values and
  valid multi-slice values retain their existing behavior.

SuTerm additionally supplies complete bounded frames before decoding, rejects
invalid type-specific lengths and mismatched DATA lengths, requires complete
consumption of non-DATA replies with that same mature codec (including both
STATUS strings and VERSION extension pairs), and limits decoded directory
retention. These patches do not create a second protocol decoder.
Regression coverage lives in `src-tauri/src/sftp_protocol.rs`.
