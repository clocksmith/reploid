/**
 * @fileoverview LLM Client
 * Unified interface for model inference.
 * Supports Proxy (HTTP), Browser-Native (WebLLM/WebGPU), and Direct Cloud API execution.
 */

import {
  getCurrentReploidSessionStorage as getReploidSessionStorage,
  getCurrentReploidStorage as getReploidStorage
} from '../../shared/instance.js';

const LLMClient = {
  metadata: {
    id: 'LLMClient',
    version: '1.0.0',
    genesis: { introduced: 'capsule' },
    dependencies: ['Utils', 'ProviderRegistry', 'RateLimiter?', 'StreamParser?', 'TransformersClient?'],
    type: 'service'
  },

  factory: (deps) => {
    const { Utils, ProviderRegistry, RateLimiter, StreamParser, TransformersClient } = deps;
    const { logger, Errors } = Utils;

    // Fallback rate limiter if not provided
    const _limiter = RateLimiter ? RateLimiter.createLimiter(60) : { waitForToken: async () => {} };
    const _activeRequests = new Map();
    const _activeProviders = new Map();
    // WebLLM State
    let _webLlmEngine = null;
    let _currentWebModelId = null;
    let _webLlmLoaderPromise = null;

    // Cleanup WebLLM engine and release GPU memory
    const cleanupWebLlmEngine = async () => {
      if (_webLlmEngine) {
        try {
          logger.info('[LLM] Cleaning up WebLLM engine...');
          // WebLLM 0.2.x uses unload(), newer versions may use different method
          if (typeof _webLlmEngine.unload === 'function') {
            await _webLlmEngine.unload();
          } else if (typeof _webLlmEngine.resetChat === 'function') {
            await _webLlmEngine.resetChat();
          }
          _webLlmEngine = null;
          _currentWebModelId = null;
          logger.info('[LLM] WebLLM engine cleaned up, GPU memory released');
        } catch (e) {
          logger.warn('[LLM] Error during WebLLM cleanup:', e.message);
          // Force null even on error
          _webLlmEngine = null;
          _currentWebModelId = null;
        }
      }
    };

    const ensureWebLlmReady = async () => {
      if (typeof window === 'undefined') {
        throw new Errors.ConfigError('WebLLM is only available in browser environments');
      }

      if (window.webllm) return window.webllm;
      if (_webLlmLoaderPromise) return _webLlmLoaderPromise;

      _webLlmLoaderPromise = import('https://esm.run/@mlc-ai/web-llm')
        .then(mod => {
          window.webllm = window.webllm || mod;
          return window.webllm;
        })
        .catch((err) => {
          _webLlmLoaderPromise = null;
          logger.error('[LLM] Failed to load WebLLM runtime', err);
          throw new Errors.ConfigError('Failed to load WebLLM runtime');
        });

      return _webLlmLoaderPromise;
    };

    // --- Helper: Stream Parser (Proxy Mode) ---
    const parseProxyStreamChunk = (chunk, buffer) => {
      const text = buffer + chunk;
      const lines = text.split('\n');
      const remaining = lines.pop() || '';
      const updates = [];

      for (const line of lines) {
        const clean = line.trim();
        if (!clean || clean === 'data: [DONE]') continue;
        if (clean.startsWith('data: ')) {
          try {
            const jsonStr = clean.substring(6);
            if (!jsonStr.startsWith('{')) continue; // Skip malformed chunks
            const json = JSON.parse(jsonStr);
            const content = json.choices?.[0]?.delta?.content
              || json.message?.content
              || json.response
              || '';
            if (content) updates.push(content);
          } catch (e) {
            // Log malformed chunks at debug level
            logger.debug('[LLM] Malformed stream chunk:', clean.substring(6, 50));
          }
        }
      }
      return { updates, remaining };
    };

    // --- Helper: Clean Thoughts ---
    const stripThoughts = (text) => {
        return text
            .replace(/<think>[\s\S]*?<\/think>/gi, '')
            .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
            .trim();
    };

    const getProxyClientId = () => {
      const storage = getReploidStorage();
      if (typeof window === 'undefined' || !storage.raw) {
        return 'server';
      }

      const key = 'REPLOID_CLIENT_ID';
      let clientId = storage.getItem(key);
      if (clientId) return clientId;

      clientId = Utils.generateId('client');
      storage.setItem(key, clientId);
      return clientId;
    };

    // --- Helper: Check Native Tool Support ---
    const supportsNativeTools = (modelConfig) => {
      if (!modelConfig?.id) return false;
      const model = modelConfig.id.toLowerCase();
      const provider = modelConfig.provider?.toLowerCase();

      if (provider === 'external') return true;

      if (provider === 'openai' || model.startsWith('gpt-')) {
        return true;
      }

      if (provider === 'gemini' || model.startsWith('gemini-')) {
        return true;
      }

      return false;
    };

    // --- Helper: Parse OpenAI Tool Calls ---
    const parseOpenAIToolCalls = (message) => {
      if (!message?.tool_calls?.length) return null;

      return message.tool_calls.map(tc => ({
        id: tc.id,
        name: tc.function?.name,
        args: (() => {
          try {
            return JSON.parse(tc.function?.arguments || '{}');
          } catch {
            return {};
          }
        })()
      }));
    };

    const sanitizeGeminiSchema = (value) => {
      if (Array.isArray(value)) {
        return value.map(sanitizeGeminiSchema);
      }

      if (!value || typeof value !== 'object') {
        return value;
      }

      const sanitized = {};
      for (const [key, nestedValue] of Object.entries(value)) {
        if (key === '$schema' || key === 'additionalProperties') continue;
        sanitized[key] = sanitizeGeminiSchema(nestedValue);
      }
      return sanitized;
    };

    const toGeminiFunctionDeclaration = (tool) => {
      const declaration = tool?.function || tool;
      const name = String(declaration?.name || '').trim();

      if (!name) return null;

      return {
        name,
        description: declaration.description || '',
        parameters: sanitizeGeminiSchema(declaration.parameters || {
          type: 'object',
          properties: {}
        })
      };
    };

    const buildGeminiTools = (tools = []) => {
      const functionDeclarations = tools
        .map(toGeminiFunctionDeclaration)
        .filter(Boolean);

      return functionDeclarations.length > 0
        ? [{ functionDeclarations }]
        : null;
    };

    const parseGeminiToolCalls = (parts = []) => {
      const toolCalls = [];

      for (const [index, part] of parts.entries()) {
        const functionCall = part?.functionCall;
        if (!functionCall?.name) continue;

        toolCalls.push({
          id: functionCall.id || `gemini_${Date.now()}_${index}`,
          name: functionCall.name,
          args: functionCall.args || {}
        });
      }

      return toolCalls.length > 0 ? toolCalls : null;
    };

    const parseGeminiContent = (data) => {
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const fullContent = parts
        .map(part => part?.text || '')
        .join('');

      return {
        content: fullContent,
        toolCalls: parseGeminiToolCalls(parts)
      };
    };

    const TRANSIENT_API_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
    const DIRECT_CLOUD_RETRY_DELAYS_MS = [750, 2000];

    const sleepWithAbort = (delayMs, signal) => new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason || new Error('Request aborted'));
        return;
      }

      const timeoutId = setTimeout(() => {
        signal?.removeEventListener?.('abort', onAbort);
        resolve();
      }, delayMs);

      const onAbort = () => {
        clearTimeout(timeoutId);
        reject(signal.reason || new Error('Request aborted'));
      };

      signal?.addEventListener?.('abort', onAbort, { once: true });
    });

    const parseRetryAfterMs = (value) => {
      if (!value) return null;

      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        return seconds * 1000;
      }

      const retryAt = Date.parse(value);
      if (Number.isFinite(retryAt)) {
        return Math.max(0, retryAt - Date.now());
      }

      return null;
    };

    const fetchWithTransientRetry = async (url, init, label) => {
      let response = null;

      for (let attempt = 0; attempt <= DIRECT_CLOUD_RETRY_DELAYS_MS.length; attempt++) {
        response = await fetch(url, init);
        const canRetry = TRANSIENT_API_STATUSES.has(response.status)
          && attempt < DIRECT_CLOUD_RETRY_DELAYS_MS.length
          && !init.signal?.aborted;

        if (!canRetry) {
          return response;
        }

        const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
        const delayMs = retryAfterMs ?? DIRECT_CLOUD_RETRY_DELAYS_MS[attempt];
        logger.warn(`[LLM] ${label} returned ${response.status}; retrying request`);
        try {
          await response.body?.cancel?.();
        } catch {
          // Ignore cleanup failures between retry attempts.
        }
        await sleepWithAbort(delayMs, init.signal);
      }

      return response;
    };

    const readProxyErrorBody = async (response) => {
      const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      if (contentType.includes('application/json')) {
        try {
          const data = await response.json();
          return {
            body: data,
            message: data?.error?.message || data?.error || data?.message || null
          };
        } catch {
          return { body: null, message: null };
        }
      }

      try {
        const text = await response.text();
        return {
          body: text,
          message: text ? text.slice(0, 240) : null
        };
      } catch {
        return { body: null, message: null };
      }
    };

    // --- Mode: Browser-Native (WebLLM) ---
    const _chatBrowser = async (messages, modelConfig, onUpdate, requestId) => {
        logger.info(`[LLM] Browser-Native Request to ${modelConfig.id}`);

        await ensureWebLlmReady();

        try {
            // Initialize Engine if needed or model changed
            if (!_webLlmEngine || _currentWebModelId !== modelConfig.id) {
                // Cleanup previous engine before loading new model
                if (_webLlmEngine && _currentWebModelId !== modelConfig.id) {
                  logger.info(`[LLM] Switching model from ${_currentWebModelId} to ${modelConfig.id}`);
                  await cleanupWebLlmEngine();
                }

                logger.info(`[LLM] Initializing WebLLM Engine for ${modelConfig.id}...`);

                let lastReportedProgress = -5; // Track last reported progress for 5% increments
                let lastProgressTime = Date.now();
                const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000; // 10 minute timeout

                const enginePromise = window.webllm.CreateMLCEngine(
                    modelConfig.id,
                    {
                        initProgressCallback: (report) => {
                            lastProgressTime = Date.now(); // Reset timeout on any progress
                            logger.debug(`[WebLLM] Loading: ${report.text}`);

                            if (onUpdate) {
                                // Extract progress percentage if available
                                const progressMatch = report.text.match(/(\d+(?:\.\d+)?)\s*%/);
                                if (progressMatch) {
                                    const progress = Math.floor(parseFloat(progressMatch[1]));
                                    // Only update at 5% increments
                                    if (progress >= lastReportedProgress + 5) {
                                        lastReportedProgress = Math.floor(progress / 5) * 5;
                                        onUpdate(`[System: Downloading model... ${lastReportedProgress}%]\n`);
                                    }
                                } else if (report.text.toLowerCase().includes('download')) {
                                    onUpdate(`[System: Downloading model...]\n`);
                                } else if (report.text.toLowerCase().includes('loading')) {
                                    onUpdate(`[System: Loading model into GPU...]\n`);
                                }
                            }
                        },
                        // Use larger context window to prevent context overflow errors
                        context_window_size: modelConfig.contextSize || 32768
                    }
                );

                // Add timeout that resets on progress
                const timeoutPromise = new Promise((_, reject) => {
                    const checkTimeout = setInterval(() => {
                        if (Date.now() - lastProgressTime > DOWNLOAD_TIMEOUT_MS) {
                            clearInterval(checkTimeout);
                            reject(new Error('Model download stalled - no progress for 10 minutes'));
                        }
                    }, 30000); // Check every 30s

                    // Clean up interval when engine loads
                    enginePromise.then(() => clearInterval(checkTimeout)).catch(() => clearInterval(checkTimeout));
                });

                try {
                    _webLlmEngine = await Promise.race([enginePromise, timeoutPromise]);
                } catch (timeoutErr) {
                    _webLlmEngine = null;
                    _currentWebModelId = null;
                    throw new Errors.ApiError(`Model download failed: ${timeoutErr.message}. Check your internet connection.`, 504);
                }

                _currentWebModelId = modelConfig.id;
            }

            const chatMessages = messages.map(m => ({
                role: m.role,
                content: m.content
            }));

            let fullContent = "";

            if (onUpdate) {
                const chunks = await _webLlmEngine.chat.completions.create({
                    messages: chatMessages,
                    stream: true,
                    temperature: 0.7
                });

                for await (const chunk of chunks) {
                    const delta = chunk.choices[0]?.delta?.content || "";
                    if (delta) {
                        fullContent += delta;
                        onUpdate(delta);
                    }
                }
            } else {
                const reply = await _webLlmEngine.chat.completions.create({
                    messages: chatMessages,
                    stream: false,
                    temperature: 0.7
                });
                fullContent = reply.choices[0].message.content;
            }

            return {
                requestId,
                content: stripThoughts(fullContent),
                raw: fullContent,
                model: modelConfig.id,
                timestamp: Date.now(),
                provider: 'webllm'
            };

        } catch (err) {
            logger.error('[LLM] WebLLM Error', err);
            if (err.message.includes('device') || err.message.includes('memory')) {
                _webLlmEngine = null;
                _currentWebModelId = null;
            }
            throw new Errors.ApiError(`WebLLM Execution Failed: ${err.message}`, 500);
        }
    };

    // --- Mode: Proxy (HTTP) ---
    const _chatProxy = async (messages, modelConfig, onUpdate, requestId, control = {}) => {
      control.signal?.throwIfAborted();
      const endpoint = modelConfig.endpoint || '/api/chat';
      const controller = new AbortController();
      const abortFromParent = () => controller.abort(control.signal?.reason);
      if (control.signal) {
        control.signal.addEventListener('abort', abortFromParent, { once: true });
      }
      _activeRequests.set(requestId, controller);

      try {
        // Only request streaming if we have StreamParser to handle SSE format
        const canStreamResponse = !!onUpdate && !!StreamParser;
        const requestBody = {
            model: modelConfig.id,
            provider: modelConfig.provider,
            messages: messages,
            stream: canStreamResponse,
            apiKey: modelConfig.apiKey
        };

        if (modelConfig.provider === 'ollama') {
            requestBody.options = { temperature: 0.7 };
        }

        const proxyHeaders = {
          'Content-Type': 'application/json',
          'X-Reploid-Client-Id': getProxyClientId()
        };
        if (modelConfig.authMode === 'firebase_auth_and_app_check' || modelConfig.serverType === 'firebase-function') {
          throw new Error('The hosted Zero test provider was retired. Select another model.');
        }

        const response = await fetchWithTransientRetry(endpoint, {
          method: 'POST',
          headers: proxyHeaders,
          body: JSON.stringify(requestBody),
          signal: controller.signal
        }, 'Proxy API');

        if (!response.ok) {
          const errorBody = await readProxyErrorBody(response);
          const message = errorBody.message
            ? `API Error ${response.status}: ${errorBody.message}`
            : `API Error ${response.status}`;
          const error = new Errors.ApiError(message, response.status, {
            responseBody: errorBody.body,
            responseMessage: errorBody.message,
            endpoint,
            provider: modelConfig.provider,
            model: modelConfig.id
          });
          error.retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
          error.responseBody = errorBody.body;
          error.responseMessage = errorBody.message;
          throw error;
        }

        let fullContent = '';

        if (canStreamResponse && response.body) {
          const rawReader = response.body.getReader();
          const reader = StreamParser.withStreamTimeout(rawReader, StreamParser.DEFAULT_STREAM_TIMEOUT_MS, controller);
          const decoder = new TextDecoder();
          let buffer = '';

          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              const chunk = decoder.decode(value, { stream: true });
              const { updates, remaining } = parseProxyStreamChunk(chunk, buffer);
              buffer = remaining;

              for (const text of updates) {
                fullContent += text;
                onUpdate(text);
              }
            }

            // Process remaining buffer on stream end
            if (buffer.trim()) {
              const { updates } = parseProxyStreamChunk(buffer + '\n', '');
              for (const text of updates) {
                fullContent += text;
                onUpdate(text);
              }
            }
          } finally {
            reader.releaseLock();
          }
        } else {
          const data = await response.json();
          fullContent = data.content || data.choices?.[0]?.message?.content || '';
        }

        return {
          requestId,
          content: stripThoughts(fullContent),
          raw: fullContent,
          model: modelConfig.id,
          timestamp: Date.now(),
          provider: modelConfig.provider
        };

      } finally {
        if (control.signal) {
          control.signal.removeEventListener('abort', abortFromParent);
        }
        _activeRequests.delete(requestId);
      }
    };

    // --- Mode: Direct Cloud API (browser-cloud) ---
    const CLOUD_API_ENDPOINTS = {
      gemini: 'https://generativelanguage.googleapis.com/v1beta/models',
      openai: 'https://api.openai.com/v1/chat/completions',
      anthropic: 'https://api.anthropic.com/v1/messages'
    };

    const _chatCloudDirect = async (messages, modelConfig, onUpdate, requestId, control = {}) => {
      control.signal?.throwIfAborted();
      const provider = modelConfig.provider;
      const storageKey = `${provider.toUpperCase()}_API_KEY`;
      const reploidStorageKey = `REPLOID_KEY_${provider.toUpperCase()}`;
      const storage = getReploidStorage();
      const sessionStore = getReploidSessionStorage();
      let apiKey = typeof modelConfig.getApiKey === 'function'
        ? await modelConfig.getApiKey()
        : modelConfig.apiKey
          || sessionStore.getItem(reploidStorageKey)
          || storage.getItem(reploidStorageKey)
          || storage.getItem(storageKey);
      const canStreamResponse = !!onUpdate && !!StreamParser;

      if (!apiKey) {
        throw new Errors.ConfigError(`API key required for ${provider}. Please add your API key in model settings.`);
      }

      // Validate API key format - detect corrupted localStorage
      if (apiKey.includes('[INFO]') || apiKey.includes('[Boot]') || apiKey.includes(' ') || apiKey.length > 200) {
        logger.error(`[LLM] Corrupted API key detected in localStorage (${storageKey}). Clearing invalid value.`);
        storage.removeItem(storageKey, { removeLegacy: true });
        storage.removeItem(reploidStorageKey, { removeLegacy: true });
        throw new Errors.ConfigError(`API key for ${provider} was corrupted. Please re-enter your API key in model settings.`);
      }

      const controller = new AbortController();
      const abortFromParent = () => controller.abort(control.signal?.reason);
      if (control.signal) {
        control.signal.addEventListener('abort', abortFromParent, { once: true });
      }
      _activeRequests.set(requestId, controller);

      try {
        let response;
        let fullContent = '';

        if (provider === 'gemini') {
          // Google Gemini API (latest format with system_instruction support)
          const action = canStreamResponse ? 'streamGenerateContent' : 'generateContent';
          const queryParams = canStreamResponse ? `?alt=sse&key=${apiKey}` : `?key=${apiKey}`;
          const geminiBase = modelConfig.baseUrl
            ? String(modelConfig.baseUrl).replace(/\/$/, '')
            : CLOUD_API_ENDPOINTS.gemini;
          const endpoint = `${geminiBase}/${modelConfig.id}:${action}${queryParams}`;

          // Extract system message for system_instruction
          const systemMsg = messages.find(m => m.role === 'system');
          const nonSystemMsgs = messages.filter(m => m.role !== 'system');

          // Convert to Gemini format (user/model roles)
          const geminiMessages = nonSystemMsgs
            .filter(m => String(m.content || '').trim())
            .map(m => ({
              role: m.role === 'assistant' ? 'model' : 'user',
              parts: [{ text: m.content }]
            }));

          const requestBody = {
            contents: geminiMessages,
            generationConfig: {
              temperature: 0.7,
              maxOutputTokens: 8192,
              topP: 0.95
            }
          };

          // Add system instruction if present (supported in Gemini 1.5+)
          if (systemMsg?.content) {
            requestBody.system_instruction = {
              parts: [{ text: systemMsg.content }]
            };
          }

          const geminiTools = buildGeminiTools(modelConfig.tools || []);
          if (geminiTools) {
            requestBody.tools = geminiTools;
          }

          response = await fetchWithTransientRetry(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Referer': 'https://replo.id'
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal
          }, 'Gemini API');

          if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw new Errors.ApiError(`Gemini API Error: ${errData.error?.message || response.status}`, response.status);
          }

          let toolCalls = null;

          if (canStreamResponse && response.body) {
            if (geminiTools && StreamParser.parseGeminiStreamWithTools) {
              const streamResult = await StreamParser.parseGeminiStreamWithTools(response, onUpdate, { abortController: controller });
              fullContent = streamResult.content;
              toolCalls = streamResult.toolCalls;
            } else {
              fullContent = await StreamParser.parseForProvider(response, 'gemini', onUpdate, { abortController: controller });
            }
          } else {
            const data = await response.json();
            const parsed = parseGeminiContent(data);
            fullContent = parsed.content;
            toolCalls = parsed.toolCalls;
          }

          if (toolCalls?.length > 0) {
            return {
              requestId,
              content: fullContent,
              raw: fullContent,
              model: modelConfig.id,
              timestamp: Date.now(),
              provider: provider,
              toolCalls
            };
          }

        } else if (provider === 'openai' || provider === 'other') {
          // OpenAI API with native tool calling support
          const customBase = modelConfig.baseUrl ? String(modelConfig.baseUrl).replace(/\/$/, '') : '';
          let openAiEndpoint = CLOUD_API_ENDPOINTS.openai;
          if (customBase) {
            openAiEndpoint = customBase.endsWith('/chat/completions')
              ? customBase
              : `${customBase}/chat/completions`;
          }
          if (provider === 'other' && !customBase) {
            throw new Errors.ConfigError('Custom provider requires baseUrl');
          }

          const requestBody = {
            model: modelConfig.id,
            messages: messages,
            stream: canStreamResponse,
            temperature: 0.7
          };

          // Add tools if provided and model supports them
          if (modelConfig.tools?.length > 0) {
            requestBody.tools = modelConfig.tools;
            requestBody.tool_choice = 'auto';
          }

          response = await fetchWithTransientRetry(openAiEndpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal
          }, 'OpenAI API');

          if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw new Errors.ApiError(`OpenAI API Error: ${errData.error?.message || response.status}`, response.status);
          }

          let toolCalls = null;

          if (canStreamResponse && response.body) {
            // Streaming mode with tool call support
            if (StreamParser.parseOpenAIStreamWithTools) {
              const streamResult = await StreamParser.parseOpenAIStreamWithTools(response, onUpdate, { abortController: controller });
              fullContent = streamResult.content;
              toolCalls = streamResult.toolCalls;
            } else {
              // Fallback to text-only parsing
              fullContent = await StreamParser.parseForProvider(response, 'openai', onUpdate, { abortController: controller });
            }
          } else {
            const data = await response.json();
            const message = data.choices?.[0]?.message;
            fullContent = message?.content || '';
            toolCalls = parseOpenAIToolCalls(message);
          }

          // Return early with tool calls if present
          if (toolCalls?.length > 0) {
            return {
              requestId,
              content: fullContent,
              raw: fullContent,
              model: modelConfig.id,
              timestamp: Date.now(),
              provider: provider,
              toolCalls // Native tool calls!
            };
          }

        } else if (provider === 'anthropic') {
          // Anthropic Claude API (latest version)
          const systemMsg = messages.find(m => m.role === 'system');
          const nonSystemMsgs = messages.filter(m => m.role !== 'system');
          const anthropicEndpoint = modelConfig.baseUrl
            ? String(modelConfig.baseUrl).replace(/\/$/, '')
            : CLOUD_API_ENDPOINTS.anthropic;

          response = await fetchWithTransientRetry(anthropicEndpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
              'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({
              model: modelConfig.id,
              max_tokens: 8192,
              ...(systemMsg?.content ? { system: systemMsg.content } : {}),
              messages: nonSystemMsgs.map(m => ({
                role: m.role,
                content: m.content
              })),
              stream: canStreamResponse
            }),
            signal: controller.signal
          }, 'Anthropic API');

          if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw new Errors.ApiError(`Anthropic API Error: ${errData.error?.message || response.status}`, response.status);
          }

          if (canStreamResponse && response.body) {
            fullContent = await StreamParser.parseForProvider(response, 'anthropic', onUpdate, { abortController: controller });
          } else {
            const data = await response.json();
            fullContent = data.content?.[0]?.text || '';
          }

        } else {
          throw new Errors.ConfigError(`Unsupported cloud provider: ${provider}`);
        }

        return {
          requestId,
          content: stripThoughts(fullContent),
          raw: fullContent,
          model: modelConfig.id,
          timestamp: Date.now(),
          provider: provider
        };

      } finally {
        if (control.signal) {
          control.signal.removeEventListener('abort', abortFromParent);
        }
        _activeRequests.delete(requestId);
      }
    };

    // --- Mode: Transformers.js ---
    const _chatTransformers = async (messages, modelConfig, onUpdate, requestId) => {
      if (!TransformersClient) {
        throw new Errors.ConfigError('TransformersClient not available');
      }

      logger.info(`[LLM] Transformers.js Request to ${modelConfig.id}`);

      const response = await TransformersClient.chat(messages, modelConfig, onUpdate);
      return {
        ...response,
        requestId
      };
    };

    const normalizeResponse = (response, providerId, modelConfig, requestId) => {
      const base = response && typeof response === 'object' ? response : {};
      const raw = typeof base.raw === 'string'
        ? base.raw
        : (typeof base.content === 'string' ? base.content : '');
      const content = typeof base.content === 'string'
        ? stripThoughts(base.content)
        : stripThoughts(raw);

      return {
        ...base,
        requestId,
        provider: base.provider || providerId || modelConfig?.provider || null,
        model: base.model || modelConfig?.modelId || modelConfig?.id || null,
        timestamp: base.timestamp || Date.now(),
        raw,
        content
      };
    };

    const createProxyProvider = () => ({
      chat: (messages, modelConfig, requestId, control) => _chatProxy(messages, modelConfig, null, requestId, control),
      stream: (messages, modelConfig, onUpdate, requestId, control) => _chatProxy(messages, modelConfig, onUpdate, requestId, control),
      status: () => ({ available: true, mode: 'proxy' })
    });

    const createWebLLMProvider = () => ({
      chat: (messages, modelConfig, requestId) => _chatBrowser(messages, modelConfig, null, requestId),
      stream: (messages, modelConfig, onUpdate, requestId) => _chatBrowser(messages, modelConfig, onUpdate, requestId),
      status: () => getWebLLMStatus()
    });

    const createTransformersProvider = () => ({
      chat: (messages, modelConfig, requestId) => _chatTransformers(messages, modelConfig, null, requestId),
      stream: (messages, modelConfig, onUpdate, requestId) => _chatTransformers(messages, modelConfig, onUpdate, requestId),
      status: () => getTransformersStatus()
    });

    const createMockProvider = () => ({
      chat: async (messages, modelConfig, requestId) => {
        const provider = globalThis.window?.MockLLMProvider || globalThis.MockLLMProvider;
        if (!provider || typeof provider.chat !== 'function') {
          throw new Errors.ConfigError('MockLLMProvider not installed');
        }
        return provider.chat(messages, modelConfig, requestId);
      },
      stream: async (messages, modelConfig, onUpdate, requestId) => {
        const provider = globalThis.window?.MockLLMProvider || globalThis.MockLLMProvider;
        if (!provider || typeof provider.chat !== 'function') {
          throw new Errors.ConfigError('MockLLMProvider not installed');
        }
        const response = await provider.chat(messages, modelConfig, requestId);
        const text = response?.raw || response?.content || '';
        if (text && typeof onUpdate === 'function') onUpdate(text);
        return response;
      },
      status: () => ({ available: true, mode: 'mock' })
    });

    const createCloudProvider = (providerId) => ({
      chat: (messages, modelConfig, requestId, control) => {
        if (modelConfig.hostType === 'browser-cloud') {
          return _chatCloudDirect(messages, modelConfig, null, requestId, control);
        }
        return _chatProxy(messages, modelConfig, null, requestId, control);
      },
      stream: (messages, modelConfig, onUpdate, requestId, control) => {
        if (modelConfig.hostType === 'browser-cloud') {
          return _chatCloudDirect(messages, modelConfig, onUpdate, requestId, control);
        }
        return _chatProxy(messages, modelConfig, onUpdate, requestId, control);
      },
      status: () => ({ available: true, mode: 'cloud', provider: providerId })
    });

    let _providersRegistered = false;
    const registerBuiltInProviders = () => {
      if (_providersRegistered || !ProviderRegistry) return;

      if (!ProviderRegistry.hasProvider('proxy')) {
        ProviderRegistry.registerProvider('proxy', createProxyProvider());
      }
      if (!ProviderRegistry.hasProvider('webllm')) {
        ProviderRegistry.registerProvider('webllm', createWebLLMProvider());
      }
      if (!ProviderRegistry.hasProvider('transformers')) {
        ProviderRegistry.registerProvider('transformers', createTransformersProvider());
      }
      if (!ProviderRegistry.hasProvider('mock')) {
        ProviderRegistry.registerProvider('mock', createMockProvider());
      }
      if (!ProviderRegistry.hasProvider('openai')) {
        ProviderRegistry.registerProvider('openai', createCloudProvider('openai'));
      }
      if (!ProviderRegistry.hasProvider('gemini')) {
        ProviderRegistry.registerProvider('gemini', createCloudProvider('gemini'));
      }
      if (!ProviderRegistry.hasProvider('anthropic')) {
        ProviderRegistry.registerProvider('anthropic', createCloudProvider('anthropic'));
      }
      if (!ProviderRegistry.hasProvider('other')) {
        ProviderRegistry.registerProvider('other', createCloudProvider('other'));
      }

      _providersRegistered = true;
    };

    const resolveProviderId = (modelConfig) => {
      const provider = modelConfig?.provider?.toLowerCase();

      if (provider === 'reploid' || modelConfig?.hostType === 'reploid-mesh') return 'reploid';
      if (provider === 'doppler') return 'doppler';
      if (provider === 'transformers') return 'transformers';
      if (provider === 'webllm') return 'webllm';
      if (provider === 'other' && modelConfig?.hostType === 'browser-cloud') return 'other';
      if (modelConfig?.queryMethod === 'browser') return 'webllm';

      if (TransformersClient?.isTransformersModel?.(modelConfig?.id)) {
        return 'transformers';
      }

      if (provider === 'ollama') return 'proxy';
      if (provider && ProviderRegistry?.hasProvider(provider)) return provider;

      return 'proxy';
    };

    const ensureDopplerProvider = async () => {
      if (!ProviderRegistry) {
        throw new Errors.ConfigError('ProviderRegistry not available');
      }
      return ProviderRegistry.getProvider('doppler');
    };

    const loadLoRAAdapter = async (adapter) => {
      const provider = await ensureDopplerProvider();
      if (typeof provider.loadLoRAAdapter !== 'function') {
        throw new Errors.ConfigError('DOPPLER provider does not support LoRA adapters');
      }
      await provider.loadLoRAAdapter(adapter);
      return provider.getActiveLoRA ? provider.getActiveLoRA() : null;
    };

    const unloadLoRAAdapter = async () => {
      const provider = await ensureDopplerProvider();
      if (typeof provider.unloadLoRAAdapter !== 'function') {
        throw new Errors.ConfigError('DOPPLER provider does not support LoRA adapters');
      }
      await provider.unloadLoRAAdapter();
    };

    const getActiveLoRA = () => {
      const provider = ProviderRegistry?.getLoadedProvider?.('doppler');
      if (!provider || typeof provider.getActiveLoRA !== 'function') return null;
      return provider.getActiveLoRA();
    };

    const prefillKV = async (prompt, modelConfig, options = {}) => {
      if (!modelConfig) {
        throw new Errors.ConfigError('Model config required for KV prefill');
      }
      const provider = await ensureDopplerProvider();

      if (typeof provider.prefillKV !== 'function') {
        throw new Errors.ConfigError('DOPPLER provider does not support KV prefill');
      }

      return provider.prefillKV(prompt, modelConfig, options);
    };

    /**
     * @param {Array} messages - Chat messages
     * @param {Object} modelConfig - Model configuration
     * @param {Function} onUpdate - Streaming callback
     * @param {Object} options - Additional options
     * @param {Array} options.tools - Tool schemas for native tool calling
     */
    const chat = async (messages, modelConfig, onUpdate = null, options = {}) => {
      options.signal?.throwIfAborted();
      await _limiter.waitForToken();
      options.signal?.throwIfAborted();

      if (!modelConfig) {
        throw new Errors.ConfigError('Model config required');
      }

      registerBuiltInProviders();

      const requestId = Utils.generateId('req');

      // Merge tools into modelConfig if native tools supported
      const configWithTools = { ...modelConfig };
      if (options.tools?.length > 0 && supportsNativeTools(modelConfig)) {
        configWithTools.tools = options.tools;
        logger.info(`[LLM] Native tool calling enabled with ${options.tools.length} tools`);
      }

      const providerId = resolveProviderId(configWithTools);
      const provider = await ProviderRegistry.getProvider(providerId, { modelConfig: configWithTools });

      if (!provider || typeof provider.chat !== 'function') {
        throw new Errors.ConfigError(`Provider not available: ${providerId}`);
      }

      options.signal?.throwIfAborted();
      _activeProviders.set(requestId, provider);
      try {
        const control = { signal: options.signal };
        const response = onUpdate && typeof provider.stream === 'function'
          ? await provider.stream(messages, configWithTools, onUpdate, requestId, control)
          : await provider.chat(messages, configWithTools, requestId, control);
        options.signal?.throwIfAborted();
        return normalizeResponse(response, providerId, configWithTools, requestId);
      } finally {
        _activeProviders.delete(requestId);
      }
    };

    const abortRequest = (requestId) => {
      const controller = _activeRequests.get(requestId);
      if (controller) {
        controller.abort();
        return true;
      }
      return _activeProviders.get(requestId)?.abort?.(requestId) === true;
    };

    const getWebLLMStatus = () => {
        return {
            loaded: !!_webLlmEngine,
            model: _currentWebModelId
        };
    };

    const getTransformersStatus = () => {
        if (!TransformersClient) return { available: false };
        return TransformersClient.getStatus();
    };

    const getDopplerStatus = () => {
        const provider = ProviderRegistry?.getLoadedProvider?.('doppler');
        if (!provider || typeof provider.status !== 'function') {
          return { available: false, initialized: false };
        }
        return provider.status();
    };

    // Release GPU memory (useful when switching providers or on error)
    const releaseGPUMemory = async () => {
      await cleanupWebLlmEngine();
      if (TransformersClient?.unload) {
        await TransformersClient.unload();
      }
      const dopplerProvider = ProviderRegistry?.getLoadedProvider?.('doppler');
      if (dopplerProvider?.destroy) {
        await dopplerProvider.destroy();
      }
      logger.info('[LLM] All GPU memory released');
    };

    return {
      chat,
      abortRequest,
      getWebLLMStatus,
      getTransformersStatus,
      getDopplerStatus,
      loadLoRAAdapter,
      unloadLoRAAdapter,
      getActiveLoRA,
      prefillKV,
      releaseGPUMemory,
      supportsNativeTools
    };
  }
};

export default LLMClient;
