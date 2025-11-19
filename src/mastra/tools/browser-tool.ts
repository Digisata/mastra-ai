import { Stagehand } from '@browserbasehq/stagehand';
import { createTool } from '@mastra/core/tools';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

// Type definitions for Stagehand observations
interface Observation {
  description: string;
  [key: string]: any;
}

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export const browserTool = createTool({
  id: 'browser-browse',
  description: 'Browse the web using Browserbase and Stagehand to extract information from websites',
  inputSchema: z.object({
    url: z.string().url().describe('The URL to visit'),
    objective: z.string().describe('What information to extract or what action to perform on the page'),
    waitForSelector: z.string().optional().describe('CSS selector to wait for before extracting content'),
  }),
  outputSchema: z.object({
    success: z.boolean(),
    content: z.string(),
    title: z.string(),
    url: z.string(),
    error: z.string().optional(),
  }),
  execute: async ({ context }) => {
    let stagehand = null;
    try {
      const { url, objective, waitForSelector } = context;
      
      stagehand = new Stagehand({
        env: 'BROWSERBASE',
        apiKey: process.env.BROWSERBASE_API_KEY,
        projectId: process.env.BROWSERBASE_PROJECT_ID,
        modelName: 'groq/llama-3.3-70b-versatile',
        modelClientOptions: {
          apiKey: process.env.GROQ_API_KEY,
        },
        browserbaseSessionCreateParams: {
          browserSettings: {
            solveCaptchas: true,
            fingerprint: {
              browsers: ['chrome'],
              devices: ['desktop'],
              operatingSystems: ['windows', 'macos'],
              locales: ['en-US', 'en'],
            },
          },
        },
      });

      await stagehand.init();
      
      const page = await stagehand.page;
      await page.goto(url, { waitUntil: 'networkidle' });
      
      // Wait for specific selector if provided
      if (waitForSelector) {
        await page.waitForSelector(waitForSelector, { timeout: 10000 });
      }
      
      // Get page title
      const title = await page.title();
      
      // Extract page content
      const htmlContent = await page.content();
      
      // Simple text extraction from HTML
      const textContent = htmlContent
        .replace(/<script[^>]*>.*?<\/script>/gis, '')
        .replace(/<style[^>]*>.*?<\/style>/gis, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      
      const content = `Page: ${title}\n\nContent: ${textContent.substring(0, 5000)}...`;
      
      return {
        success: true,
        content: content || 'No content extracted',
        title,
        url,
      };
    } catch (error) {
      console.error('Browser tool error:', error);
      return {
        success: false,
        content: '',
        title: '',
        url: context.url,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      };
    } finally {
      // Always try to close the session
      if (stagehand) {
        try {
          await stagehand.close();
        } catch (closeError) {
          console.error('Error closing Stagehand session:', closeError);
        }
      }
    }
  },
});

export const browserSearchTool = createTool({
  id: 'browser-search',
  description: 'Search the web and browse results to find information',
  inputSchema: z.object({
    query: z.string().describe('Search query'),
    maxResults: z.union([z.number(), z.string()]).optional().default(3).describe('Maximum number of search results to check'),
  }),
  outputSchema: z.object({
    success: z.boolean(),
    results: z.array(z.object({
      title: z.string(),
      url: z.string(),
      content: z.string(),
    })),
    error: z.string().optional(),
  }),
  execute: async ({ context }) => {
    let stagehand = null;
    try {
      const { query, maxResults } = context;
      const maxResultsNum = typeof maxResults === 'string' ? parseInt(maxResults, 10) : maxResults || 3;
      
      stagehand = new Stagehand({
        env: 'BROWSERBASE',
        apiKey: process.env.BROWSERBASE_API_KEY,
        projectId: process.env.BROWSERBASE_PROJECT_ID,
        modelName: 'groq/llama-3.3-70b-versatile',
        modelClientOptions: {
          apiKey: process.env.GROQ_API_KEY,
        },
        browserbaseSessionCreateParams: {
          browserSettings: {
            solveCaptchas: true,
            fingerprint: {
              browsers: ['chrome'],
              devices: ['desktop'],
              operatingSystems: ['windows', 'macos'],
              locales: ['en-US', 'en'],
            },
          },
        },
      });

      await stagehand.init();
      
      const page = await stagehand.page;
      
      // Go to a search engine (using DuckDuckGo for privacy)
      await page.goto('https://duckduckgo.com/', { waitUntil: 'networkidle' });
      
      // Type search query
      await page.fill('#searchbox_input', query);
      await page.press('#searchbox_input', 'Enter');
      
      // Wait for search results
      try {
        await page.waitForSelector('[data-testid="result"]', { timeout: 10000 });
      } catch (error) {
        // Try alternative selectors for DuckDuckGo
        await page.waitForSelector('.result', { timeout: 5000 });
      }
      
      // Extract search results
      const searchResults = await page.evaluate((max: number) => {
        const results = document.querySelectorAll('[data-testid="result"]') ||
                       document.querySelectorAll('.result');
        const extractedResults = [];
        
        for (let i = 0; i < Math.min(results.length, max); i++) {
          const result = results[i];
          const titleElement = result.querySelector('h2 a');
          const snippetElement = result.querySelector('[data-testid="result-snippet"]') ||
                                result.querySelector('.result__snippet');
          
          if (titleElement && snippetElement) {
            extractedResults.push({
              title: titleElement.textContent || '',
              url: titleElement.getAttribute('href') || '',
              snippet: snippetElement.textContent || '',
            });
          }
        }
        
        return extractedResults;
      }, maxResultsNum);
      
      // Now visit each result to get more detailed content
      const detailedResults = [];
      
      for (const result of searchResults) {
        try {
          await page.goto(result.url, { waitUntil: 'networkidle', timeout: 15000 });
          
          const htmlContent = await page.content();
          const textContent = htmlContent
            .replace(/<script[^>]*>.*?<\/script>/gis, '')
            .replace(/<style[^>]*>.*?<\/style>/gis, '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          
          detailedResults.push({
            title: result.title,
            url: result.url,
            content: textContent.substring(0, 1000) || result.snippet,
          });
        } catch (error) {
          // If we can't visit a page, just use the snippet
          detailedResults.push({
            title: result.title,
            url: result.url,
            content: result.snippet,
          });
        }
      }
      
      return {
        success: true,
        results: detailedResults,
      };
    } catch (error) {
      console.error('Browser search tool error:', error);
      
      // Handle specific Browserbase errors
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
      if (errorMessage.includes('429') || errorMessage.includes('concurrent sessions')) {
        return {
          success: false,
          results: [],
          error: 'Browserbase session limit exceeded. Please wait a moment and try again.',
        };
      }
      
      return {
        success: false,
        results: [],
        error: errorMessage,
      };
    } finally {
      // Always try to close the session
      if (stagehand) {
        try {
          await stagehand.close();
        } catch (closeError) {
          console.error('Error closing Stagehand session:', closeError);
        }
      }
    }
  },
});
