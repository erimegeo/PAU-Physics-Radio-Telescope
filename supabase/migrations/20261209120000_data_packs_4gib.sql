-- Raises the 'data-packs' bucket limit to 4 GiB (the HI4PI pack is about 2.85 GB).
-- The storage service has its own global limit (UPLOAD_FILE_SIZE_LIMIT on the live server, set in
-- Coolify; config.toml [storage] file_size_limit locally). It must be at least as large as
-- 4 GiB, otherwise this bucket limit never takes effect.

update storage.buckets set file_size_limit = 4294967296 where id = 'data-packs';
