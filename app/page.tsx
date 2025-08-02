'use client';

import { useState, useEffect } from 'react';
import Papa from 'papaparse';

interface TranslationRow {
  key: string;
  source: string;
  english: string;
  translation: string;
  translationColumnName?: string;
}

interface DifferenceRow extends TranslationRow {
  translation1: string;
  translation2: string;
  columnName1: string;
  columnName2: string;
}

interface LLMResult extends DifferenceRow {
  winner: string;
  reasoning: string;
}

interface ProcessingState {
  isProcessing: boolean;
  progress: { current: number; total: number };
  sampledDifferences: DifferenceRow[];
  provider: 'openai' | 'anthropic' | '';
  model: string;
  prompt: string;
  batchSize: number;
  parallelBatches: number;
}

export default function Home() {
  const [file1, setFile1] = useState<File | null>(null);
  const [file2, setFile2] = useState<File | null>(null);
  const [data1, setData1] = useState<TranslationRow[]>([]);
  const [data2, setData2] = useState<TranslationRow[]>([]);
  const [differences, setDifferences] = useState<DifferenceRow[]>([]);
  const [sampleSize, setSampleSize] = useState<number>(5);
  const [sampledDifferences, setSampledDifferences] = useState<DifferenceRow[]>([]);
  const [validationError, setValidationError] = useState<string>('');
  const [selectedProvider, setSelectedProvider] = useState<'openai' | 'anthropic' | null>(null);
  const [provider, setProvider] = useState<'openai' | 'anthropic' | ''>('');
  const [model, setModel] = useState<string>('');
  const [prompt, setPrompt] = useState<string>(`You are a translation quality evaluator. Given two translations for the same text, determine which translation is better and explain why.

For each row, analyze:
1. Accuracy to the source and English text
2. Natural language flow
3. Cultural appropriateness
4. Grammar and spelling

Respond with JSON format: {"winner": "<column_name_1 or column_name_2>", "reasoning": "your explanation"}`);
  const [results, setResults] = useState<LLMResult[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingProgress, setProcessingProgress] = useState<{current: number, total: number}>({ current: 0, total: 0 });
  const [processingMessage, setProcessingMessage] = useState<string>('');
  const [apiError, setApiError] = useState<string>('');
  const [batchSize, setBatchSize] = useState<number>(5);
  const [parallelBatches, setParallelBatches] = useState<number>(3);

  // Load processing state from localStorage on mount
  useEffect(() => {
    const savedState = localStorage.getItem('processingState');
    if (savedState) {
      try {
        const state: ProcessingState = JSON.parse(savedState);
        if (state.isProcessing) {
          // Resume from where we left off
          setIsProcessing(state.isProcessing);
          setProcessingProgress(state.progress);
          setSampledDifferences(state.sampledDifferences);
          setProvider(state.provider);
          setSelectedProvider(state.provider === '' ? null : state.provider);
          setModel(state.model);
          setPrompt(state.prompt);
          setBatchSize(state.batchSize || 5);
          setParallelBatches(state.parallelBatches || 3);
          setProcessingMessage('Resuming processing... Please click "Analyze with LLM" to continue.');
          // Clear the saved state
          localStorage.removeItem('processingState');
        }
      } catch (error) {
        console.error('Failed to load processing state:', error);
      }
    }
  }, []);

  const parseCSV = (file: File): Promise<TranslationRow[]> => {
    return new Promise((resolve, reject) => {
      Papa.parse(file, {
        header: true,
        complete: (results) => {
          const data = results.data as any[];
          if (data.length === 0) {
            resolve([]);
            return;
          }
          
          // Get the actual column names from the first row
          const columns = Object.keys(data[0]);
          
          // Find the translation column (any column that's not key, source, or english)
          const translationColumn = columns.find(col => {
            const lowerCol = col.toLowerCase();
            return !lowerCol.includes('key') && 
                   !lowerCol.includes('source') && 
                   !lowerCol.includes('english');
          }) || 'translation';
          
          const parsed = data.map(row => ({
            key: row.key || row.Key || '',
            source: row.source || row.Source || '',
            english: row.english || row.English || row['english copy'] || row['English Copy'] || '',
            translation: row[translationColumn] || '',
            translationColumnName: translationColumn
          }));
          resolve(parsed);
        },
        error: (error) => reject(error)
      });
    });
  };

  const handleFileUpload = async (fileNumber: 1 | 2) => {
    const file = fileNumber === 1 ? file1 : file2;
    if (!file) return;

    try {
      const data = await parseCSV(file);
      if (fileNumber === 1) {
        setData1(data);
      } else {
        setData2(data);
      }

      if ((fileNumber === 1 && data2.length > 0) || (fileNumber === 2 && data1.length > 0)) {
        validateAndCompare(fileNumber === 1 ? data : data1, fileNumber === 1 ? data2 : data);
      }
    } catch (error) {
      setValidationError(`Error parsing CSV ${fileNumber}: ${error}`);
    }
  };

  const validateAndCompare = (dataset1: TranslationRow[], dataset2: TranslationRow[]) => {
    setValidationError('');
    const errors: string[] = [];

    if (dataset1.length !== dataset2.length) {
      errors.push(`Row count mismatch: File 1 has ${dataset1.length} rows, File 2 has ${dataset2.length} rows`);
    }

    const keyMap1 = new Map(dataset1.map(row => [row.key, row]));
    const keyMap2 = new Map(dataset2.map(row => [row.key, row]));

    const diffs: DifferenceRow[] = [];

    dataset1.forEach((row1, index) => {
      const row2 = keyMap2.get(row1.key);
      
      if (!row2) {
        errors.push(`Key "${row1.key}" from File 1 not found in File 2`);
        return;
      }

      if (row1.source !== row2.source) {
        errors.push(`Source mismatch for key "${row1.key}"`);
      }

      if (row1.english !== row2.english) {
        errors.push(`English copy mismatch for key "${row1.key}"`);
      }

      if (row1.translation !== row2.translation) {
        diffs.push({
          key: row1.key,
          source: row1.source,
          english: row1.english,
          translation: row1.translation,
          translation1: row1.translation,
          translation2: row2.translation,
          columnName1: row1.translationColumnName || 'translation',
          columnName2: row2.translationColumnName || 'translation'
        });
      }
    });

    dataset2.forEach(row2 => {
      if (!keyMap1.has(row2.key)) {
        errors.push(`Key "${row2.key}" from File 2 not found in File 1`);
      }
    });

    if (errors.length > 0) {
      setValidationError(errors.slice(0, 10).join('\n') + (errors.length > 10 ? `\n... and ${errors.length - 10} more errors` : ''));
    }

    setDifferences(diffs);
  };

  const handleRandomSample = () => {
    if (sampleSize > differences.length) {
      setSampledDifferences(differences);
      return;
    }

    const shuffled = [...differences].sort(() => Math.random() - 0.5);
    const sampled = shuffled.slice(0, sampleSize);
    setSampledDifferences(sampled);
  };

  const handleLLMAnalysis = async () => {
    if (!selectedProvider) {
      alert('Please select a provider');
      return;
    }

    if (!model) {
      alert('Please select a model');
      return;
    }

    const apiKey = selectedProvider === 'openai' 
      ? process.env.NEXT_PUBLIC_OPENAI_API_KEY 
      : process.env.NEXT_PUBLIC_ANTHROPIC_API_KEY;

    if (!apiKey) {
      alert(`No API key found for ${selectedProvider}. Please check your .env.local file.`);
      return;
    }

    setIsProcessing(true);
    setApiError('');
    setProcessingProgress({ current: 0, total: sampledDifferences.length });
    const results: LLMResult[] = [];

    // Save state to localStorage for recovery
    const saveProcessingState = (current: number) => {
      const state: ProcessingState = {
        isProcessing: true,
        progress: { current, total: sampledDifferences.length },
        sampledDifferences,
        provider,
        model,
        prompt,
        batchSize,
        parallelBatches
      };
      localStorage.setItem('processingState', JSON.stringify(state));
    };

    // Process a single batch of items
    const processBatch = async (batch: DifferenceRow[]): Promise<LLMResult[]> => {
      const batchResults = await Promise.all(
        batch.map(async (diff) => {
          try {
            const response = await callLLM(diff);
            return {
              ...diff,
              ...response
            };
          } catch (error) {
            console.error(`Error processing ${diff.key}:`, error);
            return {
              ...diff,
              winner: 'Error',
              reasoning: `Failed to process: ${error}`
            };
          }
        })
      );
      return batchResults;
    };

    try {
      // Split items into batches
      const batches: DifferenceRow[][] = [];
      for (let i = 0; i < sampledDifferences.length; i += batchSize) {
        batches.push(sampledDifferences.slice(i, i + batchSize));
      }

      let processedCount = 0;

      // Process batches with controlled parallelism
      for (let i = 0; i < batches.length; i += parallelBatches) {
        const currentBatches = batches.slice(i, i + parallelBatches);
        const batchPromises = currentBatches.map(batch => processBatch(batch));
        
        setProcessingMessage(`Processing batches ${i + 1}-${Math.min(i + parallelBatches, batches.length)} of ${batches.length}...`);
        
        const batchResults = await Promise.all(batchPromises);
        
        // Flatten results and add to main results array
        for (const batchResult of batchResults) {
          results.push(...batchResult);
          processedCount += batchResult.length;
          setProcessingProgress({ current: processedCount, total: sampledDifferences.length });
          saveProcessingState(processedCount);
        }
      }

      setResults(results);
      setProcessingMessage('Processing complete!');
      setTimeout(() => setProcessingMessage(''), 3000);
    } catch (error) {
      setApiError(`Error calling LLM: ${error}`);
    } finally {
      setIsProcessing(false);
      setProcessingProgress({ current: 0, total: 0 });
      localStorage.removeItem('processingState');
    }
  };

  const downloadResultsAsCSV = () => {
    if (results.length === 0) return;

    // Prepare CSV headers
    const headers = ['Key', 'Source', 'English', results[0].columnName1, results[0].columnName2, 'Winner', 'Reasoning'];
    
    // Prepare CSV rows
    const rows = results.map(result => [
      result.key,
      result.source,
      result.english,
      result.translation1,
      result.translation2,
      result.winner,
      result.reasoning
    ]);

    // Convert to CSV format
    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.map(cell => {
        // Escape quotes and wrap in quotes if contains comma, newline, or quotes
        const escaped = String(cell).replace(/"/g, '""');
        return /[,\n"]/.test(escaped) ? `"${escaped}"` : escaped;
      }).join(','))
    ].join('\n');

    // Create blob and download
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `translation_comparison_results_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const callLLM = async (diff: DifferenceRow): Promise<{ winner: string, reasoning: string }> => {
    const updatedPrompt = prompt.replace('<column_name_1 or column_name_2>', `"${diff.columnName1}" or "${diff.columnName2}"`);
    
    const content = `
Key: ${diff.key}
Source: ${diff.source}
English: ${diff.english}
${diff.columnName1}: ${diff.translation1}
${diff.columnName2}: ${diff.translation2}
`;

    const apiKey = selectedProvider === 'openai' 
      ? process.env.NEXT_PUBLIC_OPENAI_API_KEY 
      : process.env.NEXT_PUBLIC_ANTHROPIC_API_KEY;

    if (provider === 'openai') {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: model,
          messages: [
            { role: 'system', content: updatedPrompt },
            { role: 'user', content: content }
          ],
          response_format: { type: 'json_object' }
        })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: { message: `HTTP ${response.status}` } }));
        console.error('OpenAI API Error:', errorData);
        const errorMessage = errorData.error?.message || `API Error: ${response.status}`;
        if (response.status === 401) {
          throw new Error('Invalid API key. Please check your OpenAI API key in .env.local');
        } else if (response.status === 429) {
          throw new Error('Rate limit exceeded. Please wait a moment and try again.');
        } else if (response.status === 404) {
          throw new Error(`Model '${model}' not found. Please check if you have access to this model.`);
        }
        throw new Error(errorMessage);
      }

      const data = await response.json();
      return JSON.parse(data.choices[0].message.content);
    } else {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: model,
          max_tokens: 1024,
          messages: [
            { 
              role: 'user', 
              content: `${updatedPrompt}\n\n${content}\n\nRespond only with valid JSON.`
            }
          ]
        })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: { message: `HTTP ${response.status}` } }));
        console.error('Anthropic API Error:', errorData);
        const errorMessage = errorData.error?.message || `API Error: ${response.status}`;
        if (response.status === 401) {
          throw new Error('Invalid API key. Please check your Anthropic API key in .env.local');
        } else if (response.status === 429) {
          throw new Error('Rate limit exceeded. Please wait a moment and try again.');
        } else if (response.status === 404) {
          throw new Error(`Model '${model}' not found. Please check if you have access to this model.`);
        }
        throw new Error(errorMessage);
      }

      const data = await response.json();
      return JSON.parse(data.content[0].text);
    }
  };

  return (
    <main className="min-h-screen p-8 bg-gray-50">
      <div className="max-w-7xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">Translation Comparison Tool</h1>

        <div className="bg-white rounded-lg shadow p-6 mb-6">
          <h2 className="text-xl font-semibold mb-4">Step 1: Upload CSV Files</h2>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-2">CSV File 1</label>
              <input
                type="file"
                accept=".csv"
                onChange={(e) => setFile1(e.target.files?.[0] || null)}
                className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
              />
              {file1 && (
                <button
                  onClick={() => handleFileUpload(1)}
                  className="mt-2 px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
                >
                  Process File 1
                </button>
              )}
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">CSV File 2</label>
              <input
                type="file"
                accept=".csv"
                onChange={(e) => setFile2(e.target.files?.[0] || null)}
                className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
              />
              {file2 && (
                <button
                  onClick={() => handleFileUpload(2)}
                  className="mt-2 px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
                >
                  Process File 2
                </button>
              )}
            </div>
          </div>

          {validationError && (
            <div className="mt-4 p-4 bg-red-50 border border-red-200 rounded">
              <h3 className="font-semibold text-red-800 mb-2">Validation Errors:</h3>
              <pre className="text-sm text-red-700 whitespace-pre-wrap">{validationError}</pre>
            </div>
          )}
        </div>

        {differences.length > 0 && !validationError && (
          <>
            <div className="bg-white rounded-lg shadow p-6 mb-6">
              <h2 className="text-xl font-semibold mb-4">
                Step 2: Found {differences.length} Translation Differences
              </h2>
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <table className="min-w-full table-auto">
                  <thead className="bg-gray-100 sticky top-0">
                    <tr>
                      <th className="px-4 py-2 text-left">Key</th>
                      <th className="px-4 py-2 text-left">Source</th>
                      <th className="px-4 py-2 text-left">English</th>
                      <th className="px-4 py-2 text-left">{differences[0]?.columnName1 || 'Translation 1'}</th>
                      <th className="px-4 py-2 text-left">{differences[0]?.columnName2 || 'Translation 2'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {differences.slice(0, 20).map((diff, index) => (
                      <tr key={index} className="border-t">
                        <td className="px-4 py-2">{diff.key}</td>
                        <td className="px-4 py-2">{diff.source}</td>
                        <td className="px-4 py-2">{diff.english}</td>
                        <td className="px-4 py-2">{diff.translation1}</td>
                        <td className="px-4 py-2">{diff.translation2}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {differences.length > 20 && (
                  <p className="text-gray-500 text-sm mt-2">
                    Showing first 20 of {differences.length} differences
                  </p>
                )}
              </div>
            </div>

            <div className="bg-white rounded-lg shadow p-6 mb-6">
              <h2 className="text-xl font-semibold mb-4">Step 3: Random Sampling</h2>
              <div className="flex items-center gap-4">
                <label>Sample size:</label>
                <input
                  type="number"
                  min="1"
                  max={differences.length}
                  value={sampleSize}
                  onChange={(e) => setSampleSize(parseInt(e.target.value) || 1)}
                  className="border rounded px-3 py-1 w-24"
                />
                <button
                  onClick={handleRandomSample}
                  className="px-4 py-2 bg-green-500 text-white rounded hover:bg-green-600"
                >
                  Generate Random Sample
                </button>
              </div>

              {sampledDifferences.length > 0 && (
                <div className="mt-6">
                  <h3 className="font-semibold mb-3 text-gray-700">Sampled {sampledDifferences.length} rows for analysis</h3>
                  <div className="border rounded-lg overflow-hidden">
                    <div className="overflow-x-auto max-h-96 overflow-y-auto bg-gray-50">
                      <table className="min-w-full table-auto text-sm">
                        <thead className="bg-gray-200 sticky top-0 shadow-sm">
                          <tr>
                            <th className="px-4 py-3 text-left font-medium text-gray-700 border-r border-gray-300">Key</th>
                            <th className="px-4 py-3 text-left font-medium text-gray-700 border-r border-gray-300">{sampledDifferences[0]?.columnName1 || 'Translation 1'}</th>
                            <th className="px-4 py-3 text-left font-medium text-gray-700">{sampledDifferences[0]?.columnName2 || 'Translation 2'}</th>
                          </tr>
                        </thead>
                        <tbody className="bg-white divide-y divide-gray-200">
                          {sampledDifferences.map((diff, index) => (
                            <tr key={index} className="hover:bg-blue-50 transition-colors">
                              <td className="px-4 py-3 font-mono text-xs text-gray-900 border-r border-gray-200 align-top">
                                <div className="max-w-xs truncate" title={diff.key}>
                                  {diff.key}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-gray-800 border-r border-gray-200">
                                <div className="max-w-md">
                                  {diff.translation1}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-gray-800">
                                <div className="max-w-md">
                                  {diff.translation2}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <p className="text-xs text-gray-500 mt-2">
                    These rows will be analyzed by the selected LLM to determine translation quality.
                  </p>
                </div>
              )}
            </div>
          </>
        )}

        {sampledDifferences.length > 0 && (
          <div className="bg-white rounded-lg shadow p-6 mb-6">
            <h2 className="text-xl font-semibold mb-4">Step 4: LLM Analysis</h2>
            
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium mb-2">Provider</label>
                  <select
                    value={provider}
                    onChange={(e) => {
                      const newProvider = e.target.value as 'openai' | 'anthropic' | '';
                      setProvider(newProvider);
                      setSelectedProvider(newProvider === '' ? null : newProvider);
                      setModel(''); // Reset model selection when provider changes
                    }}
                    className="w-full border rounded px-3 py-2"
                  >
                    <option value="">Select a provider</option>
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium mb-2">Model</label>
                  <select
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="w-full border rounded px-3 py-2"
                    disabled={!provider}
                  >
                    <option value="">Select a model</option>
                    {provider === 'openai' ? (
                      <>
                        <option value="gpt-4.1">GPT-4.1 (Latest)</option>
                        <option value="gpt-4.1-mini">GPT-4.1 Mini</option>
                        <option value="gpt-4.1-nano">GPT-4.1 Nano</option>
                        <option value="o3">o3 (Advanced Reasoning)</option>
                        <option value="o4-mini">o4-mini (Fast Reasoning)</option>
                        <option value="o3-mini-2025-01-31">o3-mini (Cost-Efficient Reasoning)</option>
                        <option value="o1">o1 (Reasoning Model)</option>
                        <option value="o1-mini">o1-mini</option>
                        <option value="gpt-4o-2025-01-16">GPT-4o (Jan 2025)</option>
                        <option value="gpt-4o">GPT-4o</option>
                        <option value="gpt-4o-2024-11-20">GPT-4o (Nov 2024)</option>
                        <option value="gpt-4o-mini">GPT-4o Mini</option>
                        <option value="gpt-4-turbo">GPT-4 Turbo</option>
                        <option value="gpt-4">GPT-4</option>
                        <option value="gpt-3.5-turbo">GPT-3.5 Turbo</option>
                      </>
                    ) : provider === 'anthropic' ? (
                      <>
                        <option value="claude-opus-4-20250514">Claude 4 Opus (Most Powerful)</option>
                        <option value="claude-4-sonnet-20250514">Claude 4 Sonnet</option>
                        <option value="claude-3-7-sonnet-latest">Claude 3.7 Sonnet (Hybrid Reasoning)</option>
                        <option value="claude-3-7-sonnet-20250219">Claude 3.7 Sonnet (Feb 2025)</option>
                        <option value="claude-3-5-sonnet-latest">Claude 3.5 Sonnet (Latest)</option>
                        <option value="claude-3-5-sonnet-20241022">Claude 3.5 Sonnet (Oct 2024)</option>
                        <option value="claude-3-5-haiku-latest">Claude 3.5 Haiku (Latest)</option>
                        <option value="claude-3-5-haiku-20241022">Claude 3.5 Haiku (Oct 2024)</option>
                        <option value="claude-3-opus-latest">Claude 3 Opus (Latest)</option>
                        <option value="claude-3-opus-20240229">Claude 3 Opus (Feb 2024)</option>
                        <option value="claude-3-sonnet-20240229">Claude 3 Sonnet (Feb 2024)</option>
                        <option value="claude-3-haiku-20240307">Claude 3 Haiku (Mar 2024)</option>
                      </>
                    ) : null}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium mb-2">Prompt</label>
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  rows={6}
                  className="w-full border rounded px-3 py-2 font-mono text-sm"
                />
              </div>

              <div className="border-t pt-4">
                <h3 className="text-sm font-medium mb-3 text-gray-700">Batch Processing Configuration</h3>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium mb-2">Batch Size</label>
                    <input
                      type="number"
                      min="1"
                      max="50"
                      value={batchSize}
                      onChange={(e) => setBatchSize(parseInt(e.target.value) || 1)}
                      className="w-full border rounded px-3 py-2"
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      Number of rows to process in each batch (1-50)
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-2">Parallel Batches</label>
                    <input
                      type="number"
                      min="1"
                      max="10"
                      value={parallelBatches}
                      onChange={(e) => setParallelBatches(parseInt(e.target.value) || 1)}
                      className="w-full border rounded px-3 py-2"
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      Number of batches to process simultaneously (1-10)
                    </p>
                  </div>
                </div>
                <div className="mt-3 p-3 bg-blue-50 rounded text-sm text-blue-700">
                  <p className="font-medium">Processing Configuration:</p>
                  <p>• Total rows: {sampledDifferences.length}</p>
                  <p>• Total batches: {Math.ceil(sampledDifferences.length / batchSize)}</p>
                  <p>• Processing {batchSize * parallelBatches} rows concurrently</p>
                </div>
              </div>

              <button
                onClick={handleLLMAnalysis}
                disabled={isProcessing || !selectedProvider || !model}
                className="px-6 py-3 bg-purple-500 text-white rounded hover:bg-purple-600 disabled:bg-gray-300"
              >
                {isProcessing ? 'Processing...' : 'Analyze with LLM'}
              </button>

              {isProcessing && processingProgress.total > 0 && (
                <div className="mt-4">
                  <div className="flex justify-between mb-2">
                    <span className="text-sm font-medium text-gray-700">
                      {processingMessage}
                    </span>
                    <span className="text-sm font-medium text-gray-700">
                      {processingProgress.current} / {processingProgress.total}
                    </span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2.5">
                    <div 
                      className="bg-purple-600 h-2.5 rounded-full transition-all duration-300"
                      style={{ width: `${(processingProgress.current / processingProgress.total) * 100}%` }}
                    ></div>
                  </div>
                  <p className="text-xs text-gray-500 mt-2">
                    Processing {processingProgress.total} strings with {model} in batches of {batchSize} with {parallelBatches} parallel batches.
                  </p>
                </div>
              )}

              {apiError && (
                <div className="mt-4 p-4 bg-red-50 border border-red-200 rounded">
                  <h3 className="font-semibold text-red-800 mb-1">Error</h3>
                  <p className="text-sm text-red-700">{apiError}</p>
                </div>
              )}

              {!isProcessing && processingMessage && (
                <div className="mt-4 p-4 bg-green-50 border border-green-200 rounded">
                  <p className="text-sm text-green-700 font-medium">{processingMessage}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {results.length > 0 && (
          <div className="bg-white rounded-lg shadow p-6">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-xl font-semibold">Results</h2>
              <button
                onClick={downloadResultsAsCSV}
                className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 flex items-center gap-2"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                Download CSV
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full table-auto">
                <thead className="bg-gray-100">
                  <tr>
                    <th className="px-4 py-2 text-left">Key</th>
                    <th className="px-4 py-2 text-left">Source</th>
                    <th className="px-4 py-2 text-left">English</th>
                    <th className="px-4 py-2 text-left">{results[0]?.columnName1 || 'Translation 1'}</th>
                    <th className="px-4 py-2 text-left">{results[0]?.columnName2 || 'Translation 2'}</th>
                    <th className="px-4 py-2 text-left">Winner</th>
                    <th className="px-4 py-2 text-left">Reasoning</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((result, index) => (
                    <tr key={index} className="border-t">
                      <td className="px-4 py-2">{result.key}</td>
                      <td className="px-4 py-2">{result.source}</td>
                      <td className="px-4 py-2">{result.english}</td>
                      <td className={`px-4 py-2 ${result.winner === result.columnName1 ? 'bg-green-50' : ''}`}>
                        {result.translation1}
                      </td>
                      <td className={`px-4 py-2 ${result.winner === result.columnName2 ? 'bg-green-50' : ''}`}>
                        {result.translation2}
                      </td>
                      <td className="px-4 py-2 font-semibold">
                        {result.winner}
                      </td>
                      <td className="px-4 py-2 text-sm">{result.reasoning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}