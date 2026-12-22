const dropZone = document.getElementById('files');
const fileInput = document.getElementById('file');
const CHUNK_SIZE = 1024 * 1024 * 2 ; // 2MB chunks
const MAX_CONCURRENT_CHUNKS = 4;
const MAX_CHUNK_RETRIES = 3;

dropZone.addEventListener('dragenter', (e) => e.preventDefault());
dropZone.addEventListener('dragover', (e) => e.preventDefault());
dropZone.addEventListener('drop', handleFileDrop);

function handleFileDrop(e) {
    e.preventDefault();
    fileInput.files = e.dataTransfer.files;
    processFiles(storedPassword, Array.from(fileInput.files));
}

function handleShare(fileId, key) {
            fetch('/share', {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    password: key,
                    server_key: fileId
                })
            })
            .then(response => {
                if (!response.ok) {
                    throw new Error(`Failed to unlock file. Status: ${response.status}`);
                }
                return response.json();
            })
            .then(data => {
                if (data && data.share_link) {
                    navigator.clipboard.writeText(data.share_link)
                        .then(() => {
                            showBubble("✅ Share link copied to clipboard!");
                        })
                        .catch(() => {
                            showBubble("⚠️ Couldn't copy to clipboard");
                        });
                } else {
                    showBubble("❌ Invalid response from server.");
                }
            })
            .catch(error => {
                console.error("Error:", error);
                showBubble("❌ Failed to unlock or copy link.");
            });
        }
        
function showBubble(message) {
    const bubble = document.getElementById("bubble");
    bubble.textContent = message;
    bubble.style.opacity = 1;

    setTimeout(() => {
        bubble.style.opacity = 0;
    }, 3000); // hide after 3 seconds
}


async function processFiles(password, files) {
    let parent_id = document.getElementById('folder_path').getAttribute("current-id")
    for (const file of files) {
        let fileId;
        let totalChunks = 0;
        const resumeKey = `upload_resume:${parent_id}:${file.name}:${file.size}:${file.lastModified}`;
        try {
            // Calculate chunk count
            totalChunks = Math.ceil(file.size / CHUNK_SIZE);
            let uploadedSet = new Set();
            let resumed = false;

            const savedFileId = localStorage.getItem(resumeKey);
            if (savedFileId) {
                const status = await fetchUploadStatus(savedFileId);
                if (status && status.status === 0 && status.chunk_count === totalChunks) {
                    fileId = savedFileId;
                    uploadedSet = new Set(status.uploaded_chunks || []);
                    resumed = true;
                } else {
                    localStorage.removeItem(resumeKey);
                }
            }

            if (!resumed) {
                fileId = generateRandomId();
            }

            const key = generateEncryptionKey(password, fileId);
            const encryptedFileName = CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(file.name), key).toString();

            // --- Show progress for the current file ---
            const initialPct = totalChunks > 0 ? Math.round((uploadedSet.size / totalChunks) * 100) : 0;
            updateProgress('show', resumed ? `Resuming upload: ${file.name} (${initialPct}%)` : `Starting upload: ${file.name}`, initialPct);

            if (!resumed) {
                // Send file metadata first
                const metadataResult = await sendFileMetadata(fileId, encryptedFileName, totalChunks, file.size, parent_id);

                if (!metadataResult.ok) {
                    if (metadataResult.reason === "quota") {
                        showBubble("🚫 Upload denied: you've reached your 20GB storage limit.");
                    } else {
                        showBubble("❌ Failed to send file metadata.");
                    }
                    return; 
                }
                localStorage.setItem(resumeKey, fileId);
            }

            // Build list of remaining chunk indices and upload in parallel with retry
            const pendingIndices = [];
            for (let i = 0; i < totalChunks; i++) {
                if (!uploadedSet.has(i)) pendingIndices.push(i);
            }

            let completedCount = uploadedSet.size;
            let cursor = 0;

            async function uploadWorker() {
                while (true) {
                    const pos = cursor++;
                    if (pos >= pendingIndices.length) return;
                    const i = pendingIndices[pos];
                    const start = i * CHUNK_SIZE;
                    const end = Math.min(start + CHUNK_SIZE, file.size);
                    const chunk = file.slice(start, end);

                    const chunkData = await readChunk(chunk);
                    const processedChunk = await compressAndEncryptChunk(
                        chunkData,
                        key,
                        fileId,
                        i,
                        i === totalChunks - 1
                    );

                    await uploadChunkWithRetry(fileId, i, processedChunk);

                    completedCount++;
                    const percentComplete = Math.round((completedCount / totalChunks) * 100);
                    updateProgress('update', `Uploading ${file.name} ${percentComplete}%`, percentComplete);
                }
            }

            const workers = [];
            const workerCount = Math.min(MAX_CONCURRENT_CHUNKS, Math.max(1, pendingIndices.length));
            for (let w = 0; w < workerCount; w++) {
                workers.push(uploadWorker());
            }
            await Promise.all(workers);

            // Explicitly finalize upload on the server
            await completeFileUpload(fileId);
            localStorage.removeItem(resumeKey);

             // --- Show success and hide after delay ---
             setTimeout(() => {
                updateProgress('update', `Upload complete: ${file.name}`);
                
                // Now schedule hiding AFTER 2 seconds
                setTimeout(() => {
                  updateProgress('hide');
                }, 2000);
              }, 0); // Start immediately (or after a small delay if needed)

            // Update UI for the file (Your existing UI update code)
            const fileSection = document.getElementById('files_grid');
            const fileContainer = document.createElement('div');
            fileContainer.className = 'file-item';


            
            fileContainer.addEventListener('dblclick', async () => {
                 if (progressIndicator.style.display === 'block') {
                    alert("Another operation is already in progress."); // Prevent concurrent operations on the same indicator
                    return;
                }

                try {
                    // --- Show Progress Indicator for Download ---
                     updateProgress('show', `Starting download: ${file.name}`, 0, false, true); // isDownload = true

                    const chunks = await downloadFileChunks(
                        fileId,
                        totalChunks,
                        key,
                        (doneCount) => {
                            const percentComplete = Math.round((doneCount / totalChunks) * 100);
                            updateProgress('update', `Downloading ${file.name} ${percentComplete}%`, percentComplete, false, true);
                        }
                    );

                    // --- All chunks downloaded, prepare Blob ---
                    updateProgress('update', `Download complete: ${file.name}. Preparing file...`, 100, false, true);

                    const blob = new Blob(chunks);
                    const url = URL.createObjectURL(blob);
                    const tempLink = document.createElement('a');
                    tempLink.href = url;
                    tempLink.download = file.name;
                    document.body.appendChild(tempLink); // Required for Firefox
                    tempLink.click();
                    document.body.removeChild(tempLink); // Clean up
                    URL.revokeObjectURL(url);

                    // --- Hide indicator after success ---
                     setTimeout(() => updateProgress('hide'), 1000); // Hide shortly after click initiated

                } catch (error) {
                    console.error('Download failed:', error);
                     // --- Show error and hide ---
                     updateProgress('show', `Download failed: ${file.name}`, null, true); // isError = true
                     setTimeout(() => updateProgress('hide'), 3000);
                }
            });
            
            function handleDelete(fileId) {
                fetch(`/files/delete/file?key=${fileId}`, {
                    method: 'DELETE',
                    credentials: 'include'
                })
                .then(response => {
                    if (response.ok) {
                        console.log(`File ${file.name} deleted successfully.`);
                        fileContainer.remove();
                    } else {
                        console.error(`Failed to delete file ${file.name}. Status: ${response.status}`);
                    }
                })
                .catch(error => {
                    console.error(`Error deleting file ${file.name}:`, error);
                });
            }
            function getFileIcon(extension) {
                extension = extension.toLowerCase();
            
                const imageExts = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'];
                const videoExts = ['mp4', 'mov', 'avi', 'mkv', 'webm'];
                const audioExts = ['mp3', 'wav', 'ogg', 'flac', 'm4a'];
                const docExts   = ['doc', 'docx'];
                const pptExts   = ['ppt', 'pptx'];
                const xlsExts   = ['xls', 'xlsx'];
                const codeExts  = ['js', 'ts', 'jsx', 'tsx', 'html', 'css', 'py', 'java', 'c', 'cpp', 'rb', 'php', 'cs', 'go', 'swift', 'sql', 'bash', 'sh', 'pl', 'r', 'dart', 'kotlin', 'lua', 'yaml', 'json'];
                if (imageExts.includes(extension)) return '🖼️';
                if (videoExts.includes(extension)) return '🎬';
                if (audioExts.includes(extension)) return '🎧';
                if (extension === 'pdf') return '📄';
                if (['zip', 'rar', '7z', 'tar', 'gz'].includes(extension)) return '🗜️';
                if (['txt', 'md', 'log',"json"].includes(extension)) return '📃';
                if (['csv'].includes(extension)) return '📊';
                if (xlsExts.includes(extension)) return '📊';
                if (pptExts.includes(extension)) return '📽️';
                if (docExts.includes(extension)) return '📝';
                if (['json', 'xml'].includes(extension)) return '🧾';
                if (['db', 'sqlite'].includes(extension)) return '🗄️';
                if (['apk'].includes(extension)) return '📱';
                if (['exe', 'msi'].includes(extension)) return '💻';
                if (codeExts.includes(extension)) return '💻';
            
                return '🥸'; // Default/fallback
            }
            const iconSpan = document.createElement('span');
            iconSpan.textContent = getFileIcon(file.name.split('.').pop());
            fileContainer.appendChild(iconSpan);
    
            // File name
            const fileLabel = document.createElement('span');
            fileLabel.className = 'file-label';
            fileLabel.textContent = file.name;
    
            // File size
            const fileSize = document.createElement('span');
            fileSize.className = 'file-size';
            fileSize.textContent = formatFileSize(file.size);
    
            // Dropdown toggle arrow
            const toggleArrow = document.createElement('span');
            toggleArrow.className = 'dropdown-toggle';
            toggleArrow.textContent = '▼';
    
            // Dropdown menu
            const dropdownMenu = document.createElement('div');
            dropdownMenu.className = 'dropdown-menu';
            dropdownMenu.style.display = 'none'; // Initially hidden
    
            const shareBtn = document.createElement('button');
            shareBtn.className = 'dropdown-btn';
            shareBtn.textContent = 'Share';
    
            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'dropdown-btn';
            deleteBtn.textContent = 'Delete';
    
            shareBtn.onclick = (event) => {
              event.stopPropagation();
              handleShare(fileId, key);
            };
          
            deleteBtn.onclick = (event) => {
              event.stopPropagation();
              handleDelete(fileId);
            };
    
            dropdownMenu.appendChild(shareBtn);
            dropdownMenu.appendChild(deleteBtn);
    
            toggleArrow.onclick = (event) => {
              event.stopPropagation();
          
              // Remove any existing dropdown to avoid duplicates
              const existingMenu = document.querySelector('.dropdown-menu.global');
              if (existingMenu) existingMenu.remove();
          
              const rect = toggleArrow.getBoundingClientRect();
          
              // Clone dropdown to body
              const globalMenu = dropdownMenu.cloneNode(true);
              globalMenu.classList.add('global');
              globalMenu.style.display = 'block';
              globalMenu.style.position = 'fixed';
              globalMenu.style.top = `${rect.bottom}px`;
              globalMenu.style.left = `${rect.left}px`;
          
              // Add functionality back to buttons
              globalMenu.querySelector('.dropdown-btn:nth-child(1)').onclick = () => handleShare(fileId, key);
              globalMenu.querySelector('.dropdown-btn:nth-child(2)').onclick = () => handleDelete(fileId);
          
              document.body.appendChild(globalMenu);
          };
    
          document.addEventListener('click', () => {
            const existingMenu = document.querySelector('.dropdown-menu.global');
            if (existingMenu) existingMenu.remove();
          });
            fileContainer.appendChild(dropdownMenu);
            fileContainer.appendChild(fileLabel);
            fileContainer.appendChild(fileSize);
            fileContainer.appendChild(toggleArrow);
            
    
            fileSection.appendChild(fileContainer);
            console.log(`File metadata sent for ${file.name}`);

        } catch (error) {
            console.error(`Error processing file ${file.name}:`, error);
             // --- Show error and hide after delay ---
             updateProgress('show', `Upload failed: ${file.name}`, null, true); // isError = true
             setTimeout(() => updateProgress('hide'), 3000); // Hide after 3 seconds
        }
    }
}


async function readChunk(chunk) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.readAsArrayBuffer(chunk);
    });
}

async function compressAndEncryptChunk(chunkData, key, fileId, chunkIndex, isFinal) {
    // Compress chunk
    const compressed = pako.deflate(new Uint8Array(chunkData));

    // Authenticated AES-256-GCM encryption with index/file/finality AAD
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cryptoKey = await importAesGcmKey(key, ['encrypt']);
    const aad = buildChunkAad(fileId, chunkIndex, isFinal);
    const encryptedBuffer = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad },
        cryptoKey,
        compressed
    );

    const encryptedBytes = new Uint8Array(encryptedBuffer);
    const combined = new Uint8Array(iv.length + encryptedBytes.length);
    combined.set(iv, 0);
    combined.set(encryptedBytes, iv.length);

    return 'GCM1:' + bytesToBase64(combined);
}


async function uploadChunk(fileId, index, chunk) {
    const response = await fetch('/files/upload/chunk', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            key: fileId,
            index: index,
            data: chunk
        }),
        credentials: 'include'
    });
    
    if (!response.ok) {
        const err = new Error(`Failed to upload chunk ${index} (Status: ${response.status})`);
        err.status = response.status;
        throw err;
    }
}

async function uploadChunkWithRetry(fileId, index, chunk, maxRetries = MAX_CHUNK_RETRIES) {
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            await uploadChunk(fileId, index, chunk);
            return;
        } catch (err) {
            lastError = err;
            if (err.status && err.status >= 400 && err.status < 500) {
                throw err;
            }
            if (attempt < maxRetries) {
                await new Promise(r => setTimeout(r, 500 * Math.pow(2, attempt)));
            }
        }
    }
    throw lastError;
}

async function fetchUploadStatus(fileId) {
    try {
        const response = await fetch(`/files/upload/status?key=${encodeURIComponent(fileId)}`, {
            method: 'GET',
            credentials: 'include'
        });
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    }
}

async function completeFileUpload(fileId) {
    const response = await fetch('/files/upload/complete', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ key: fileId }),
        credentials: 'include'
    });
    if (!response.ok) {
        throw new Error(`Failed to finalize upload (Status: ${response.status})`);
    }
}

function generateRandomId() {
    return Math.random().toString(36).substring(2, 15);
}

function generateEncryptionKey(password, fileId) {
    const salt = CryptoJS.enc.Utf8.parse(fileId);
    const key = CryptoJS.PBKDF2(password, salt, {
        keySize: 256 / 32,
        iterations: 100000,
        hasher: CryptoJS.algo.SHA256
    });
    return key.toString();
}

async function sendFileMetadata(fileId, encryptedFileName, chunkCount, size, parentId) {
    try {
        const response = await fetch('/files/upload/file', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                server_key: fileId,
                file_name: encryptedFileName,
                chunk_count: chunkCount,
                size: size,
                parent_id: parentId
            })
        });

        const result = await response.json();

        if (!response.ok || result.failed) {
            // Check if the message contains quota exceeded info
            const msg = result.message?.toString() || "";
            if (msg.includes("quota")) {
                return { ok: false, reason: "quota" };
            }

            return { ok: false };
        }

        console.log("File metadata uploaded");
        return { ok: true };
    } catch (error) {
        console.error('Error sending file metadata:', error);
        return { ok: false };
    }
}


function formatFileSize(bytes) {
    if (bytes === 0) return '0 Bytes';
  
    const units = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const unitIndex = Math.floor(Math.log(bytes) / Math.log(1024));
    const size = (bytes / Math.pow(1024, unitIndex)).toFixed(2);
  
    return `${size} ${units[unitIndex]}`;
  }
