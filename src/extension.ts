import * as vscode from 'vscode';
import ollama from 'ollama';

// Create a client instance using the ollama package directly
const ollamaClient = ollama;

// --------------------
// Type Definitions
// --------------------

type MessageCommand = 'chat' | 'clearHistory' | 'updateSettings' | 'exportChat' | 'setContext';

// Base message interface
interface BaseMessage {
    command: MessageCommand;
}

// Specific message interfaces
interface ChatMessagePayload extends BaseMessage {
    command: 'chat';
    text: string;
}

interface ClearHistoryMessage extends BaseMessage {
    command: 'clearHistory';
}

interface UpdateSettingsMessage extends BaseMessage {
    command: 'updateSettings';
    settings: Partial<ExtensionState['settings']>;
}

interface ExportChatMessage extends BaseMessage {
    command: 'exportChat';
}

interface SetContextMessage extends BaseMessage {
    command: 'setContext';
    context: string;
}

// Union type for all possible messages
type IncomingMessage =
    | ChatMessagePayload
    | ClearHistoryMessage
    | UpdateSettingsMessage
    | ExportChatMessage
    | SetContextMessage;

// Chat message structure
interface ChatMessage {
    role: string;
    content: string;
    timestamp?: Date;
    metadata?: {
        model?: string;
        context?: string;
    };
}

// Code change structure
interface CodeChange {
    fileName: string;
    timestamp: Date;
    content: string;
    diff?: string;
    type: 'modification' | 'creation' | 'deletion';
}

// Code analysis structure
interface CodeAnalysis {
    fileName: string;
    timestamp: Date;
    dependencies: string[];
    imports: string[];
    functions: {
        name: string;
        params: string[];
        returnType?: string;
        complexity?: number;
    }[];
    suggestions?: string[];
}

// Context metadata structure
interface ContextMetadata {
    name: string;
    description?: string;
    created: Date;
    lastAccessed: Date;
    relatedFiles: string[];
    directoryStructure?: string;
    customInstructions?: string;
    codeChanges: CodeChange[];
    codeAnalysis: Map<string, CodeAnalysis>;
    gitContext?: {
        branch: string;
        recentCommits: string[];
    };
}

// Extension state structure
interface ExtensionState {
    chatHistory: ChatMessage[];
    currentContext?: string;
    contexts: Map<string, ContextMetadata>;
    selectedModel: string;
    settings: {
        maxContextLength: number;
        temperature: number;
        streaming: boolean;
        contextMemory: boolean;
        trackChanges: boolean;
        codeAnalysis: boolean;
    };
}

// --------------------
// Utility Functions
// --------------------

// Function to sanitize input
function sanitizeInput(input: string): string {
    return input
        .trim()
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// Function to get contextualized prompt
function getContextualizedPrompt(userPrompt: string, state: ExtensionState): string {
    if (!state.currentContext) {
        return userPrompt;
    }

    const contextData = state.contexts.get(state.currentContext);
    if (!contextData) {
        return userPrompt;
    }

    const context = [
        `Current context: ${contextData.name}`,
        contextData.description ? `Context description: ${contextData.description}` : '',
        `Active files: ${contextData.relatedFiles.join(', ')}`,
        `Directory structure:\n${contextData.directoryStructure || ''}`,
        'Recent code changes:',
        ...contextData.codeChanges.slice(-5).map(change =>
            `- ${change.fileName} (${change.type}) at ${change.timestamp.toISOString()}`
        ),
        'Code analysis:',
        ...Array.from(contextData.codeAnalysis.values())
            .slice(-3)
            .map(analysis => `- ${analysis.fileName}: ${analysis.functions.length} functions, ${analysis.imports.length} imports`)
    ]
        .filter(Boolean)
        .join('\n');

    return `[Context]\n${context}\n\n[User Query]\n${userPrompt}`;
}

// Function to get contextualized history
function getContextualizedHistory(state: ExtensionState): ChatMessage[] {
    const contextualizedHistory = state.chatHistory
        .filter(msg => !msg.metadata?.context || msg.metadata.context === state.currentContext)
        .slice(-state.settings.maxContextLength);

    return contextualizedHistory;
}

// Function to generate code suggestions (Non-Streaming)
async function generateCodeSuggestions(
    code: string,
    languageId: string
): Promise<string[]> {
    try {
        const response = await ollamaClient.chat({
            model: 'deepseek-r1:latest',
            messages: [
                {
                    role: 'system',
                    content: `You are a code review assistant. Analyze the following ${languageId} code and provide specific, actionable suggestions for improvements.`
                },
                {
                    role: 'user',
                    content: code
                }
            ],
            stream: false,
            temperature: 0.7
        });

        // Parse suggestions from the response
        const suggestions: string[] = response.message.content
            .split('\n')
            .filter((line: string) => line.trim().length > 0)
            .map((line: string) => line.trim());

        return suggestions;
    } catch (error) {
        console.error('Error generating suggestions:', error);
        return [];
    }
}

// --------------------
// Core Functions
// --------------------

// Function to handle chat messages
async function handleChatMessage(
    panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    state: ExtensionState,
    message: IncomingMessage
) {
    if (message.command !== 'chat') {
        // If not a chat message, ignore or handle accordingly
        return;
    }

    const userPrompt = sanitizeInput(message.text);
    if (!userPrompt) {
        // Notify the user about the empty message
        panel.webview.postMessage({
            command: 'error',
            text: 'Message cannot be empty.'
        });
        return;
    }

    // Create contextualized prompt
    const contextualizedPrompt = getContextualizedPrompt(userPrompt, state);

    const newMessage: ChatMessage = {
        role: 'user',
        content: userPrompt,
        timestamp: new Date(),
        metadata: {
            context: state.currentContext,
            model: state.selectedModel
        }
    };

    state.chatHistory.push(newMessage);

    try {
        const contextualizedHistory = getContextualizedHistory(state);
        let responseText = '';

        if (state.settings.streaming) {
            const streamResponse = await ollamaClient.chat({
                model: state.selectedModel,
                messages: [...contextualizedHistory, { role: 'user', content: contextualizedPrompt }],
                stream: true,
                temperature: state.settings.temperature
            }) as AsyncIterable<{ message: { content: string } }>;

            for await (const part of streamResponse) {
                responseText += part.message.content;
                panel.webview.postMessage({
                    command: 'chatResponse',
                    text: responseText,
                    isStreaming: true
                });
            }

            // After streaming is complete, add the assistant message to history
            const assistantMessage: ChatMessage = {
                role: 'assistant',
                content: responseText,
                timestamp: new Date(),
                metadata: {
                    context: state.currentContext,
                    model: state.selectedModel
                }
            };

            state.chatHistory.push(assistantMessage);
            await context.globalState.update('chatHistory', state.chatHistory);

            panel.webview.postMessage({
                command: 'chatResponse',
                text: responseText,
                isStreaming: false,
                timestamp: new Date().toISOString()
            });
        } else {
            const response = await ollamaClient.chat({
                model: state.selectedModel,
                messages: [...contextualizedHistory, { role: 'user', content: contextualizedPrompt }],
                stream: false,
                temperature: state.settings.temperature
            });

            responseText = response.message.content;

            const assistantMessage: ChatMessage = {
                role: 'assistant',
                content: responseText,
                timestamp: new Date(),
                metadata: {
                    context: state.currentContext,
                    model: state.selectedModel
                }
            };

            state.chatHistory.push(assistantMessage);
            await context.globalState.update('chatHistory', state.chatHistory);

            panel.webview.postMessage({
                command: 'chatResponse',
                text: responseText,
                isStreaming: false,
                timestamp: new Date().toISOString()
            });
        }
    } catch (err) {
        console.error('Error during AI chat:', err);
        panel.webview.postMessage({
            command: 'error',
            text: `An unexpected error occurred: ${String(err)}`
        });
    }
}

// Function to clear chat history
async function clearChatHistory(
    panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    state: ExtensionState
) {
    state.chatHistory = [];
    await context.globalState.update('chatHistory', []);
    panel.webview.postMessage({
        command: 'historyCleaned'
    });
}

// Function to update settings
async function updateSettings(
    context: vscode.ExtensionContext,
    state: ExtensionState,
    newSettings: Partial<ExtensionState['settings']>
) {
    state.settings = { ...state.settings, ...newSettings };
    await context.globalState.update('settings', state.settings);
}

// Function to export chat history
async function exportChatHistory(state: ExtensionState) {
    const exportData = {
        history: state.chatHistory,
        metadata: {
            exportDate: new Date().toISOString(),
            model: state.selectedModel,
            context: state.currentContext
        }
    };

    const uri = await vscode.window.showSaveDialog({
        filters: { 'JSON': ['json'] },
        defaultUri: vscode.Uri.parse(`chat-export-${new Date().toISOString()}.json`)
    });

    if (uri) {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(exportData, null, 2)));
        vscode.window.showInformationMessage('Chat history exported successfully!');
    }
}

// Function to create chat panel
function createChatPanel(context: vscode.ExtensionContext, state: ExtensionState) {
    const panel = vscode.window.createWebviewPanel(
        'aiChat',
        'AI Chat',
        { preserveFocus: false, viewColumn: vscode.ViewColumn.Beside },
        {
            enableScripts: true,
            retainContextWhenHidden: true
        }
    );

    panel.onDidDispose(() => {
        // Clean up resources when the panel is closed
        // Add any cleanup code here if needed
    }, null, context.subscriptions);

    panel.webview.html = getWebviewContent(state);

    panel.webview.onDidReceiveMessage(async (message: IncomingMessage) => {
        try {
            switch (message.command) {
                case 'chat':
                    await handleChatMessage(panel, context, state, message);
                    break;
                case 'clearHistory':
                    await clearChatHistory(panel, context, state);
                    break;
                case 'updateSettings':
                    await updateSettings(context, state, message.settings);
                    break;
                case 'exportChat':
                    await exportChatHistory(state);
                    break;
                case 'setContext':
                    state.currentContext = message.context;
                    await context.globalState.update('currentContext', state.currentContext);
                    break;
                default:
                    const unknownMessage = message as { command: string };
                    console.warn("Unknown command received: " + unknownMessage.command);
            }
        } catch (error) {
            console.error('Error handling message:', error);
            panel.webview.postMessage({
                command: 'error',
                text: `An error occurred: ${error instanceof Error ? error.message : String(error)}`
            });
        }
    });

    return panel;
}

// Function to get webview content
function getWebviewContent(state: ExtensionState): string {
	return /*html*/`<!DOCTYPE html>
	<html lang="en">
	<head>
		<meta charset="UTF-8">
		<meta name="viewport" content="width=device-width, initial-scale=1.0">
		<title>Enhanced DeepSeek Chat</title>
		<style>
			/* CSS Styles Here */
			:root {
				--vscode-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif;
				--primary-color: var(--vscode-button-background);
				--secondary-color: var(--vscode-button-secondaryBackground);
				--text-color: var(--vscode-editor-foreground);
				--bg-color: var(--vscode-editor-background);
			}

			body {
				font-family: var(--vscode-font-family);
				margin: 0;
				padding: 1rem;
				background-color: var(--bg-color);
				color: var(--text-color);
			}

			.container {
				max-width: 1200px;
				margin: 0 auto;
			}

			.header {
				display: flex;
				justify-content: space-between;
				align-items: center;
				margin-bottom: 1rem;
				padding: 0.5rem;
				background-color: var(--vscode-editor-lineHighlightBackground);
				border-radius: 4px;
			}

			.chat-container {
				height: calc(100vh - 250px);
				display: flex;
				flex-direction: column;
			}

			.chat-messages {
				flex: 1;
				overflow-y: auto;
				margin-bottom: 1rem;
				padding: 1rem;
				border: 1px solid var(--vscode-panel-border);
				border-radius: 4px;
			}

			.message {
				margin-bottom: 1rem;
				padding: 0.5rem;
				border-radius: 4px;
			}

			.user-message {
                background-color: var(--vscode-editor-lineHighlightBackground);
            }

            .assistant-message {
                background-color: var(--vscode-editor-selectionBackground);
            }

            .input-container {
                display: flex;
                gap: 0.5rem;
            }

            #prompt {
                flex: 1;
                min-height: 60px;
                padding: 0.5rem;
                border: 1px solid var(--vscode-input-border);
                border-radius: 4px;
                background-color: var(--vscode-input-background);
                color: var(--vscode-input-foreground);
                resize: vertical;
            }

            .button-group {
                display: flex;
                gap: 0.5rem;
            }

            button {
                padding: 0.5rem 1rem;
                border: none;
                border-radius: 4px;
                cursor: pointer;
                background-color: var(--primary-color);
                color: var(--vscode-button-foreground);
            }

            button:hover {
                opacity: 0.9;
            }

            button.secondary {
                background-color: var(--secondary-color);
            }

            .settings-panel {
                margin-top: 1rem;
                padding: 1rem;
                border: 1px solid var(--vscode-panel-border);
                border-radius: 4px;
            }

            .settings-group {
                margin-bottom: 1rem;
            }

            .settings-group label {
                display: block;
                margin-bottom: 0.5rem;
            }

            .timestamp {
                font-size: 0.8rem;
                color: var(--vscode-descriptionForeground);
            }

            .error {
                color: var(--vscode-errorForeground);
                padding: 0.5rem;
                margin: 0.5rem 0;
                border-radius: 4px;
                background-color: var(--vscode-inputValidation-errorBackground);
            }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <h2>Enhanced DeepSeek Chat</h2>
                <div class="button-group">
                    <button id="settingsBtn" class="secondary">⚙️ Settings</button>
                    <button id="exportBtn" class="secondary">📤 Export</button>
                    <button id="clearBtn" class="secondary">🗑️ Clear</button>
                </div>
            </div>

            <div class="settings-panel" style="display: none;">
                <div class="settings-group">
                    <label for="contextInput">Current Context:</label>
                    <input type="text" id="contextInput" value="${state.currentContext || ''}" 
                           placeholder="Enter context identifier...">
                </div>
                <div class="settings-group">
                    <label for="modelSelect">Model:</label>
                    <select id="modelSelect">
                        <option value="deepseek-r1:latest" ${state.selectedModel === 'deepseek-r1:latest' ? 'selected' : ''}>
                            DeepSeek R1 (Latest)
                        </option>
                        <option value="deepseek-r1:3b" ${state.selectedModel === 'deepseek-r1:3b' ? 'selected' : ''}>
                            DeepSeek R1 (3B)
                        </option>
                    </select>
                </div>
                <div class="settings-group">
                    <label for="tempRange">Temperature: <span id="tempValue">${state.settings.temperature}</span></label>
                    <input type="range" id="tempRange" min="0" max="1" step="0.1" 
                           value="${state.settings.temperature}">
                </div>
                <div class="settings-group">
                    <label>
                        <input type="checkbox" id="streamingToggle" 
                               ${state.settings.streaming ? 'checked' : ''}>
                        Enable streaming responses
                    </label>
                </div>
            </div>

            <div class="chat-container">
                <div class="chat-messages" id="chatMessages"></div>
                
                <div class="input-container">
                    <textarea id="prompt" placeholder="Type your message..." rows="3"></textarea>
                    <button id="sendBtn">Send</button>
                </div>
            </div>
        </div>

        <script>
            const vscode = acquireVsCodeApi();
            let state = ${JSON.stringify(state)};

            // Initialize the extension state
            vscode.setState(state);

            // DOM Elements
            const settingsBtn = document.getElementById('settingsBtn');
            const settingsPanel = document.querySelector('.settings-panel');
            const exportBtn = document.getElementById('exportBtn');
            const clearBtn = document.getElementById('clearBtn');
            const sendBtn = document.getElementById('sendBtn');
            const promptInput = document.getElementById('prompt');
            const chatMessages = document.getElementById('chatMessages');
            const contextInput = document.getElementById('contextInput');
            const modelSelect = document.getElementById('modelSelect');
            const tempRange = document.getElementById('tempRange');
            const tempValue = document.getElementById('tempValue');
            const streamingToggle = document.getElementById('streamingToggle');

            // Event Listeners
            settingsBtn.addEventListener('click', () => {
                settingsPanel.style.display = 
                    settingsPanel.style.display === 'none' ? 'block' : 'none';
            });

            exportBtn.addEventListener('click', () => {
                vscode.postMessage({ command: 'exportChat' });
            });

            clearBtn.addEventListener('click', () => {
                vscode.postMessage({ command: 'clearHistory' });
                chatMessages.innerHTML = '';
            });

            sendBtn.addEventListener('click', sendMessage);
            promptInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                }
            });

            contextInput.addEventListener('change', () => {
                const newContext = contextInput.value.trim();
                state.currentContext = newContext;
                vscode.postMessage({ 
                    command: 'setContext',
                    context: newContext
                });
            });

            modelSelect.addEventListener('change', () => {
                state.selectedModel = modelSelect.value;
                updateSettings();
            });

            tempRange.addEventListener('input', () => {
                const value = parseFloat(tempRange.value);
                tempValue.textContent = value.toString();
                state.settings.temperature = value;
                updateSettings();
            });

            streamingToggle.addEventListener('change', () => {
                state.settings.streaming = streamingToggle.checked;
                updateSettings();
            });

            // Helper Functions
            function sendMessage() {
                const text = promptInput.value.trim();
                if (!text) {
                    vscode.postMessage({ command: 'error', text: 'Message cannot be empty.' });
                    return;
                }

                addMessageToChat('user', text);
                vscode.postMessage({ command: 'chat', text });
                promptInput.value = '';
            }

            function addMessageToChat(role, content, timestamp = new Date().toISOString()) {
                const messageDiv = document.createElement('div');
                messageDiv.className = 'message ' + role + '-message';
                
                const timestampSpan = document.createElement('span');
                timestampSpan.className = 'timestamp';
                timestampSpan.textContent = new Date(timestamp).toLocaleTimeString();
                
                const contentP = document.createElement('p');
                contentP.textContent = content;
                
                messageDiv.appendChild(timestampSpan);
                messageDiv.appendChild(contentP);
                chatMessages.appendChild(messageDiv);
                chatMessages.scrollTop = chatMessages.scrollHeight;
            }

            function updateSettings() {
                vscode.postMessage({
                    command: 'updateSettings',
                    settings: state.settings
                });
                vscode.setState(state);
            }

            // Message Handler
            window.addEventListener('message', event => {
                const message = event.data;

                switch (message.command) {
                    case 'chatResponse': {
                        const lastMessage = chatMessages.lastElementChild;
                        if (message.isStreaming) {
                            if (lastMessage && lastMessage.classList.contains('assistant-message')) {
                                lastMessage.querySelector('p').textContent = message.text;
                            } else {
                                addMessageToChat('assistant', message.text, message.timestamp);
                            }
                        } else {
                            addMessageToChat('assistant', message.text, message.timestamp);
                        }
                        break;
                    }
                    case 'error': {
                        const errorDiv = document.createElement('div');
                        errorDiv.className = 'error';
                        errorDiv.textContent = message.text;
                        chatMessages.appendChild(errorDiv);
                        chatMessages.scrollTop = chatMessages.scrollHeight;
                        break;
                    }
                    case 'historyCleaned': {
                        chatMessages.innerHTML = '';
                        break;
                    }
                    default: {
                        console.warn('Unknown command received: ' + message.command);
                    }
                }
            });

            // Initialize chat history
            if (state.chatHistory && state.chatHistory.length > 0) {
                state.chatHistory.forEach(msg => {
                    addMessageToChat(msg.role, msg.content, msg.timestamp);
                });
            }
        </script>
    </body>
    </html>`;
}

// Function to activate the extension
export function activate(context: vscode.ExtensionContext) {
    console.log('Activating extension: Local AI Chat');

    // Initialize extension state
    const state: ExtensionState = {
        chatHistory: context.globalState.get('chatHistory', []),
        selectedModel: context.globalState.get('selectedModel', 'deepseek-r1:latest'),
        settings: context.globalState.get('settings', {
            maxContextLength: 10,
            temperature: 0.7,
            streaming: true,
            contextMemory: true,
            trackChanges: true,
            codeAnalysis: true
        }),
        contexts: new Map<string, ContextMetadata>(
            Object.entries(context.globalState.get('contexts', {})).map(([key, value]) => [key, value as ContextMetadata])
        )
    };

    // Setup file watcher
    setupFileWatcher(context, state);

    // Register commands
    const disposables = [
        vscode.commands.registerCommand('localaichat.start', () => createChatPanel(context, state)),
        vscode.commands.registerCommand('localaichat.createContext', () => createNewContext(context, state)),
        vscode.commands.registerCommand('localaichat.switchContext', () => switchContext(context, state)),
        vscode.commands.registerCommand('localaichat.clearContext', () => clearContext(context, state)),
        vscode.commands.registerCommand('localaichat.updateDirectoryStructure', () => updateDirectoryStructure(context, state)),
        vscode.commands.registerCommand('localaichat.analyzeCode', () => analyzeCurrentFile(context, state)),
        vscode.commands.registerCommand('localaichat.suggestChanges', () => suggestCodeImprovements(context, state)),
        vscode.commands.registerCommand('localaichat.trackChanges', () => trackFileChanges(context, state)),
        vscode.commands.registerCommand('localaichat.ask', async () => {
            const response = await ollamaClient.chat({
                model: 'deepseek-r1:latest',
                messages: [{ role: 'user', content: 'Why is the sky blue?' }],
                stream: false,
                temperature: 0.7
            });
            
            vscode.window.showInformationMessage(response.message.content);
        }),
        vscode.commands.registerCommand('extension.getEmbedding', async () => {
            try {
                const embedding = await getEmbedding('The sky is blue because of rayleigh scattering');
                console.log('Embedding:', embedding);
            } catch (error) {
                vscode.window.showErrorMessage(`Error: ${error}`);
            }
        })
    ];

    context.subscriptions.push(...disposables);
}

// Function to deactivate the extension
export function deactivate() {
    console.log('Deactivating extension: Local AI Chat');
}

// --------------------
// Additional Implementations
// --------------------

// File Watcher Setup
function setupFileWatcher(context: vscode.ExtensionContext, state: ExtensionState): void {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');

    watcher.onDidChange(uri => {
        if (state.settings.trackChanges) {
            trackFileChange(uri, 'modification', context, state);
        }
    });

    watcher.onDidCreate(uri => {
        if (state.settings.trackChanges) {
            trackFileChange(uri, 'creation', context, state);
        }
    });

    watcher.onDidDelete(uri => {
        if (state.settings.trackChanges) {
            trackFileChange(uri, 'deletion', context, state);
        }
    });

    context.subscriptions.push(watcher);
}

// Function to track file changes
async function trackFileChange(
    uri: vscode.Uri,
    changeType: 'modification' | 'creation' | 'deletion',
    context: vscode.ExtensionContext,
    state: ExtensionState
): Promise<void> {
    if (!state.currentContext) {return;}

    const contextData = state.contexts.get(state.currentContext);
    if (!contextData) {return;}

    let content = '';
    let diff = '';

    if (changeType !== 'deletion') {
        try {
            const document = await vscode.workspace.openTextDocument(uri);
            content = document.getText();

            // If git is available, get the diff
            const gitExtension = vscode.extensions.getExtension('vscode.git');
            if (gitExtension && gitExtension.isActive) {
                const git = gitExtension.exports.getAPI(1);
                const repository = git.repositories[0];
                if (repository) {
                    const gitDiff = await repository.diff(uri.fsPath);
                    diff = gitDiff;
                }
            }
        } catch (error) {
            console.error(`Error reading file: ${error}`);
            return;
        }
    }

    const change: CodeChange = {
        fileName: uri.fsPath,
        timestamp: new Date(),
        content,
        diff,
        type: changeType
    };

    contextData.codeChanges.push(change);

    // Keep only last 50 changes to prevent memory bloat
    if (contextData.codeChanges.length > 50) {
        contextData.codeChanges = contextData.codeChanges.slice(-50);
    }

    await context.globalState.update('contexts', Object.fromEntries(state.contexts));

    // Trigger code analysis if enabled
    if (state.settings.codeAnalysis && changeType !== 'deletion') {
        await analyzeCode(uri, context, state);
    }
}

// Function to analyze code
async function analyzeCode(
    uri: vscode.Uri,
    context: vscode.ExtensionContext,
    state: ExtensionState
): Promise<void> {
    if (!state.currentContext) {return;}

    const contextData = state.contexts.get(state.currentContext);
    if (!contextData) {return;}

    try {
        const document = await vscode.workspace.openTextDocument(uri);
        const text = document.getText();

        // Basic code analysis using regex (you can enhance this with a proper parser)
        const imports: string[] = [...text.matchAll(/import\s+.*?from\s+['"](.+?)['"]/g)].map(m => m[1]);
        const functions = [...text.matchAll(/function\s+(\w+)\s*\((.*?)\)(?:\s*:\s*(\w+))?/g)].map(m => ({
            name: m[1],
            params: m[2].split(',').map(p => p.trim()),
            returnType: m[3]
        }));

        // Analyze dependencies from package.json if it exists
        let dependencies: string[] = [];
        if (uri.fsPath.endsWith('package.json')) {
            try {
                const packageJson = JSON.parse(text);
                dependencies = [
                    ...Object.keys(packageJson.dependencies || {}),
                    ...Object.keys(packageJson.devDependencies || {})
                ];
            } catch (e) {
                console.error('Error parsing package.json:', e);
            }
        }

        const analysis: CodeAnalysis = {
            fileName: uri.fsPath,
            timestamp: new Date(),
            dependencies,
            imports,
            functions,
            suggestions: await generateCodeSuggestions(text, document.languageId)
        };

        if (!contextData.codeAnalysis) {
            contextData.codeAnalysis = new Map();
        }
        contextData.codeAnalysis.set(uri.fsPath, analysis);

        await context.globalState.update('contexts', Object.fromEntries(state.contexts));
    } catch (error) {
        console.error(`Error analyzing code: ${error}`);
    }
}

// Function to create a new context
function createNewContext(context: vscode.ExtensionContext, state: ExtensionState) {
    vscode.window.showInputBox({ prompt: 'Enter new context name' }).then(name => {
        if (name) {
            const newContext: ContextMetadata = {
                name,
                created: new Date(),
                lastAccessed: new Date(),
                relatedFiles: [],
                codeChanges: [],
                codeAnalysis: new Map()
            };
            state.contexts.set(name, newContext);
            context.globalState.update('contexts', Object.fromEntries(state.contexts));
            vscode.window.showInformationMessage(`Context "${name}" created.`);
        }
    });
}

// Function to clear the current context
function clearContext(context: vscode.ExtensionContext, state: ExtensionState) {
    if (state.currentContext) {
        state.contexts.delete(state.currentContext);
        state.currentContext = undefined;
        context.globalState.update('contexts', Object.fromEntries(state.contexts));
        context.globalState.update('currentContext', undefined);
        vscode.window.showInformationMessage('Current context cleared.');
    } else {
        vscode.window.showInformationMessage('No context is currently active.');
    }
}

// Function to switch contexts
function switchContext(context: vscode.ExtensionContext, state: ExtensionState) {
    const contexts = Array.from(state.contexts.keys());
    if (contexts.length === 0) {
        vscode.window.showInformationMessage('No contexts available to switch.');
        return;
    }

    vscode.window.showQuickPick(contexts, { placeHolder: 'Select a context to switch to' }).then(selected => {
        if (selected) {
            state.currentContext = selected;
            context.globalState.update('currentContext', selected);
            vscode.window.showInformationMessage(`Switched to context "${selected}".`);
        }
    });
}

// Function to update directory structure
function updateDirectoryStructure(context: vscode.ExtensionContext, state: ExtensionState) {
    if (!state.currentContext) {
        vscode.window.showInformationMessage('No context is currently active.');
        return;
    }

    const contextData = state.contexts.get(state.currentContext);
    if (!contextData) {
        vscode.window.showInformationMessage('Current context data not found.');
        return;
    }

    // Example: Update directory structure (replace with actual implementation)
    contextData.directoryStructure = 'Updated directory structure information.';
    context.globalState.update('contexts', Object.fromEntries(state.contexts));
    vscode.window.showInformationMessage('Directory structure updated.');
}

// Function to analyze the current file
async function analyzeCurrentFile(_context: vscode.ExtensionContext, _state: ExtensionState) {
    const editor = vscode.window.activeTextEditor;
    if (editor) {
        const uri = editor.document.uri;
        vscode.window.showInformationMessage(`Analyzing file: ${uri.fsPath}`);
    } else {
        vscode.window.showInformationMessage('No active editor found.');
    }
}

// Function to suggest code improvements
async function suggestCodeImprovements(_context: vscode.ExtensionContext, _state: ExtensionState) {
    vscode.window.showInformationMessage('Suggesting code improvements...');
}

// Function to track file changes
async function trackFileChanges(_context: vscode.ExtensionContext, _state: ExtensionState) {
    vscode.window.showInformationMessage('Tracking file changes...');
}

// Add this function to your extension
async function getEmbedding(text: string): Promise<number[]> {
    try {
        const response = await fetch('http://localhost:11434/api/embeddings', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: 'deepseek-r1:latest',
                prompt: text
            })
        });
        
        const data = await response.json();
        return data.embedding;
    } catch (error) {
        console.error('Error getting embedding:', error);
        throw error;
    }
}
