-- Changing a document's dates changes which answers are right, so it counts as a change of data for the answer cache.
CREATE TRIGGER dv_documents_validity AFTER UPDATE OF valid_from, valid_until ON documents
  BEGIN UPDATE data_version SET version = version + 1; END;
