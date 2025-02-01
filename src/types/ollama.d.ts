declare module 'ollama' {
  export interface ChatOptions {
    model: string;
    messages: { role: string; content: string }[];
    stream: false;
    temperature: number;
  }

  export interface ChatOptionsStream extends ChatOptions {
    stream: true;
  }

  export interface ChatResponse {
    message: {
      content: string;
    };
  }

  export interface ChatResponseStreamPart {
    message: {
      content: string;
    };
  }

  export function chat(_options: ChatOptions): Promise<ChatResponse>;
  export function chat(_options: ChatOptionsStream): AsyncIterable<ChatResponseStreamPart>;

  const ollama: {
    chat: typeof chat;
  };

  export default ollama;
}
