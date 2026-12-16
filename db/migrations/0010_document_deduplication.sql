-- Prevent concurrent duplicate uploads within a company/client scope.
CREATE UNIQUE INDEX company_documents_company_client_sha_unique
  ON company_documents(company_id,client_name,sha256)
  WHERE sha256 IS NOT NULL;
