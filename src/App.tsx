import { useState, useEffect } from 'react'
import { gql } from 'graphql-request';
import './App.css'
import { v4 as uuidv4 } from 'uuid';
import { PDFDocument } from "pdf-lib";

const GRAPHQL_ENDPOINT = "https://apple.services.papaya.asia/v1/graphql";
const JWT = "__JWT_TOKEN_HERE__";

const getPdfPageCount = async (input: File | ArrayBuffer): Promise<number> => {
  if (input instanceof File) {
    const arrayBuffer = await input.arrayBuffer();
    const pdf = await PDFDocument.load(arrayBuffer);
    return pdf.getPageCount();
  }

  const pdf = await PDFDocument.load(input);
  return pdf.getPageCount();
}

const UPLOAD_FILE_METADATA_QUERY = gql`
  query UploadCarrotFileMetadatas(
    $files: [UploadCarrotFileMetadatasInput!]!
    $storageProvider: StorageProviderEnum = S3
  ) {
    uploadCarrotFileMetadatas(files: $files, storageProvider: $storageProvider) {
      bucketName
      objectKey
      fileName
      mimeType
      publicUrl
      uploadPresignedUrl
      originalFileName
    }
  }
`

const INSERT_FILE_QUERY = gql`
  mutation InsertFile($input: carrot_files_insert_input!) {
    insert_carrot_files_one(object: $input) {
      id
      name
      url
    }
  }
`;

const SUBMIT_DOCUMENT_FOR_DOCUMENT_PROCESSING_DOCUMENT = gql`
  mutation CarrotSubmitDocumentForDocumentProcessing($input: carrot_documents_insert_input!) {
    insert_carrot_documents_one(object: $input) {
      id
      document_code
    }
  }
`;

/**
 * submit new document for processing
 * Supports only PDF files for now, all images should be put into 1 PDF file
 * Once submitted, process status can be retrieved by document id using DOCUMENT_DETAIL_QUERY
 */
const SubmitDocument = () => {
  const [file, setFile] = useState<File | null>(null);
  const handleSubmit = async () => {
    if (!file) return;
    // upload file to S3
    const processingDocumentId = uuidv4();
    const fileUploadId = uuidv4();
    const res = await fetch(GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${JWT}`,
        "x-hasura-role": "TenantAdmin"
      },
      body: JSON.stringify({ query: UPLOAD_FILE_METADATA_QUERY, variables: {
        "files": [{
          filePath: `tenants/428d0815-d95b-4cfc-89af-9fca38585dcc/insurers/e73bb6f5-4e78-487d-8ed6-cf54c8f44720/claim_cases/${processingDocumentId}/claim_case_documents`,
          mimeType: "application/pdf"
        }]
      }}),
    }).then(res => res.json());

    await fetch(res.data.uploadCarrotFileMetadatas[0].uploadPresignedUrl, { body: file, headers: { "Content-Type": res.data.uploadCarrotFileMetadatas[0].mimeType }, method: "PUT" });

    await fetch(GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${JWT}`,
        "x-hasura-role": "TenantAdmin"
      },
      body: JSON.stringify({ query: INSERT_FILE_QUERY, variables: {
        input: {
          id: fileUploadId,
          object_key: res.data.uploadCarrotFileMetadatas[0].objectKey,
          bucket: res.data.uploadCarrotFileMetadatas[0].bucketName,
          name: file.name,
          url: res.data.uploadCarrotFileMetadatas[0].publicUrl,
          mime_type: "application/pdf",
          storage_provider: "S3",
          size: file.size,
        },
      }}),
    }).then(res => res.json());

    await fetch(GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${JWT}`,
        "x-hasura-role": "TenantAdmin"
      },
      body: JSON.stringify({ query: SUBMIT_DOCUMENT_FOR_DOCUMENT_PROCESSING_DOCUMENT, variables: {
        input: {
          file_id: fileUploadId,
          id: processingDocumentId,
          insurer_id: "e73bb6f5-4e78-487d-8ed6-cf54c8f44720",
          document_code: uuidv4(),
          page_count: await getPdfPageCount(file),
        },
      }})
    }).then(res => res.json());

    console.log("success")
  }
  return (
    <div>
      <h2>Submit Document (PDF only)</h2>
      <input type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} accept="application/pdf" />
      <button onClick={handleSubmit}>Submit</button>
    </div>
  )
}

const DOCUMENT_DETAIL_QUERY = gql`
  query CarrotDocumentProcessing($id: uuid!) {
    carrot_documents_by_pk(id: $id) {
      id
      insurer_id
      document_code
      created_at
      type
      extracted_data
      document_processes {
        status
      }
      file {
        id
        url
      }
    }
  }
`

/**
 *
 * Document processing status:
 *
 * ERROR - Failed to process document
 * EXPIRED - Document processing timed out
 * FAILED - Document processing failed
 * PENDING - Document processing is pending
 * PROCESSING - Document processing is in progress
 * SUCCESS - Document processing is successful
 * WAITING FOR APPROVAL - Document processing is waiting for approval
 *
 * Document type:
 *
 * APPLICATION_FORM - Application form
 * CLAIM_FORM - Claim form
 * OTHER - Other document
 */
const DocumentDetail = ({ id }: { id: string }) => {
  const [document, setDocument] = useState<any>(null);
  useEffect(() => {
    const fetchDocument = async () => {
      // get detail of a document, including its processing status and extracted data
      const res = await fetch(GRAPHQL_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${JWT}`,
          "x-hasura-role": "TenantAdmin"
        },
        body: JSON.stringify({ query: DOCUMENT_DETAIL_QUERY, variables: {
          "id": id
        }}),
      });
      const data = await res.json();
      setDocument(data.data.carrot_documents_by_pk);
    }
    fetchDocument();
  }, [id]);
  if (!document) return <div>Loading...</div>;
  return (
    <div>
      <h2>{document.document_code}</h2>
      <p>{document.type}</p>
      <p>{document.created_at}</p>
      <p>{document.document_processes[0].status}</p>
      <p>{JSON.stringify(document.extracted_data, null, 2)}</p>
    </div>
  )
}


const LIST_QUERY = gql`
  query CarrotDocumentProcessing($offset: Int! = 0, $limit: Int! = 30, $where: carrot_documents_bool_exp) {
    carrot_documents(
      offset: $offset
      limit: $limit
      order_by: {created_at: desc}
      where: $where
    ) {
      id
      document_code
      type
      created_at
      created_by_user {
        id
        name
        avatar_url
      }
      document_processes {
        id
        status
        started_at
        ended_at
      }
      insurer {
        id
        name
      }
    }
  }
`

function App() {
  const [list, setList] = useState<any[]>([]);
  const [selectedDocument, setSelectedDocument] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const fetchList = async () => {
      setLoading(true);
      // get list of documents
      const res = await fetch(GRAPHQL_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${JWT}`,
          "x-hasura-role": "TenantAdmin"
        },
        body: JSON.stringify({ query: LIST_QUERY, variables: {
          "offset": 0,
          "limit": 30,
          "where": {
            "_and": [
              {
                "insurer_id": {
                  "_in": [
                    "d2739684-1ac2-4407-932d-ee4052debe70",
                    "e1e38087-ff85-44f2-97ea-503231f50223",
                    "45736b31-2f9a-4c40-b946-6a737b22195b",
                    "e73bb6f5-4e78-487d-8ed6-cf54c8f44720"
                  ]
                }
              }
            ]
          }
        }}),
      });
      const data = await res.json();
      setList(data.data.carrot_documents);
      setLoading(false);
    }
    fetchList();
  }, []);

  return (
    <>
      <SubmitDocument />
      {selectedDocument ? (
        <DocumentDetail id={selectedDocument.id} />
      ) : "View a document to see the details"}
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>Document Code</th>
            <th>Type</th>
            <th>Created At</th>
            <th>Created By User</th>
          </tr>
        </thead>
        <tbody>
          {list.map((item) => (
            <tr key={item.id}>
              <td>{item.id} <button onClick={() => setSelectedDocument(item)}>View</button></td>
              <td>{item.document_code}</td>
              <td>{item.type}</td>
              <td>{item.created_at}</td>
              <td>{item.created_by_user.name}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {loading && <div>Loading...</div>}
    </>
  )
}

export default App
