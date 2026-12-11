-- Base (~148 MB) is too weak for production speech. Drop it when no device still holds it.
-- Medium and large-v3 arrive via catalog seed on the next start, not this file.
DELETE FROM model_catalog
 WHERE id = 'whisper-cpp-base'
   AND NOT EXISTS (
     SELECT 1 FROM device_models WHERE device_models.model_id = model_catalog.id
   );
INSERT INTO schema_migrations(version) VALUES(11);
