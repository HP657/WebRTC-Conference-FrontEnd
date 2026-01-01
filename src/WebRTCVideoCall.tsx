import React, { useState, useRef, useEffect } from 'react';
import { Phone, PhoneOff, Video, VideoOff, Mic, MicOff } from 'lucide-react';

// Types
interface SignalMessage {
  type: string;
  [key: string]: any;
}

interface OfferMessage extends SignalMessage {
  type: 'offer';
  sdp: string;
  callerUserId: string;
}

interface AnswerMessage extends SignalMessage {
  type: 'answer';
  sdp: string;
}

interface IceCandidateMessage extends SignalMessage {
  type: 'iceCandidate';
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  targetUserId: string;
}

interface CallMessage extends SignalMessage {
  type: 'call';
  callerUserId: string;
  calleeUserId: string;
}

interface UserListMessage extends SignalMessage {
  type: 'userList';
  users: string[];
}

const WebRTCVideoCall: React.FC = () => {
  const [username, setUsername] = useState<string>('');
  const [isConnected, setIsConnected] = useState<boolean>(false);
  const [users, setUsers] = useState<string[]>([]);
  const [inCall, setInCall] = useState<boolean>(false);
  const [incomingCall, setIncomingCall] = useState<string | null>(null);
  const [callPartner, setCallPartner] = useState<string | null>(null);
  const [videoEnabled, setVideoEnabled] = useState<boolean>(true);
  const [audioEnabled, setAudioEnabled] = useState<boolean>(true);
  const [connectionStatus, setConnectionStatus] = useState<string>('');
  const [preparingMedia, setPreparingMedia] = useState<boolean>(false); // 미디어 준비 중

  const wsRef = useRef<WebSocket | null>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);

  const iceServers: RTCConfiguration = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' }
    ]
  };

  useEffect(() => {
    console.log('🎬 Component mounted');
    
    // WebSocket 상태 모니터링
    const checkInterval = setInterval(() => {
      if (wsRef.current) {
        const state = wsRef.current.readyState === WebSocket.OPEN ? 'OPEN' : 
                     wsRef.current.readyState === WebSocket.CONNECTING ? 'CONNECTING' :
                     wsRef.current.readyState === WebSocket.CLOSING ? 'CLOSING' : 'CLOSED';
        console.log('💓 WebSocket heartbeat:', {
          readyState: wsRef.current.readyState,
          state: state
        });
      }
    }, 5000);

    // 컴포넌트가 완전히 언마운트될 때만 실행
    return () => {
      console.log('🧹 Component will unmount - cleaning up');
      clearInterval(checkInterval);
      
      // 모든 리소스 정리
      if (localStreamRef.current) {
        console.log('🛑 Stopping local stream');
        localStreamRef.current.getTracks().forEach(track => track.stop());
      }
      if (peerConnectionRef.current) {
        console.log('🛑 Closing peer connection');
        peerConnectionRef.current.close();
      }
      if (wsRef.current) {
        console.log('🛑 Closing WebSocket');
        wsRef.current.close();
      }
    };
  }, []); // 빈 배열 - 마운트/언마운트 시에만 실행

  const connectWebSocket = (): void => {
    if (!username.trim()) {
      alert('이름을 입력해주세요');
      return;
    }

    const ws = new WebSocket(`ws://localhost:8080/signal?userId=${encodeURIComponent(username)}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setIsConnected(true);
      console.log('✅ WebSocket 연결됨');
    };

    ws.onmessage = async (event: MessageEvent) => {
      try {
        const message: SignalMessage = JSON.parse(event.data);
        console.log('📥 받은 메시지:', message);

        switch (message.type) {
          case 'userList':
            setUsers((message as UserListMessage).users.filter(u => u !== username));
            break;
          case 'call':
            setIncomingCall((message as CallMessage).callerUserId);
            // 전화가 오면 즉시 미디어 권한 요청 (미리 준비)
            prepareMediaForIncomingCall();
            break;
          case 'cancelCall':
            setIncomingCall(null);
            break;
          case 'acceptCall':
            console.log('📞 상대방이 전화를 수락했습니다');
            await startCall(message.calleeUserId, true);
            break;
          case 'offer':
            console.log('📞 Offer 받음');
            await handleOffer(message as OfferMessage);
            break;
          case 'answer':
            console.log('📞 Answer 받음');
            await handleAnswer(message as AnswerMessage);
            break;
          case 'iceCandidate':
            // Trickle ICE 비활성화 - 무시
            console.log('🧊 ICE candidate received but ignored (using complete SDP)');
            break;
          case 'hangUp':
            console.log('📴 상대방이 전화를 끊었습니다');
            endCall();
            break;
          case 'error':
            console.error('❌ Server error:', message.message);
            break;
        }
      } catch (e) {
        console.error('❌ Error parsing message:', e);
      }
    };

    ws.onclose = (event) => {
      setIsConnected(false);
      console.log('🔌 WebSocket 연결 종료:', event.code, event.reason);
      console.log('🔌 WebSocket close event details:', {
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean
      });
      
      // 스택 트레이스를 통해 어디서 close가 호출되었는지 확인
      console.trace('WebSocket closed from:');
      
      if (inCall) {
        console.log('⚠️ 통화 중 연결 끊김, 통화 종료');
        endCall();
      }
    };

    ws.onerror = (error: Event) => {
      console.error('❌ WebSocket 에러:', error);
    };
  };

  const prepareMediaForIncomingCall = async (): Promise<void> => {
    // 이미 미디어가 준비되어 있으면 스킵
    if (localStreamRef.current || preparingMedia) {
      return;
    }

    try {
      setPreparingMedia(true);
      console.log('🎤 Pre-requesting media for incoming call...');
      
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true
      });
      
      localStreamRef.current = stream;
      
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      
      console.log('✅ Media pre-loaded for incoming call');
      setPreparingMedia(false);
    } catch (error) {
      console.error('❌ Failed to prepare media:', error);
      setPreparingMedia(false);
      // 실패해도 계속 진행 (수락 시 다시 시도)
    }
  };

  const createPeerConnection = async (partnerId: string): Promise<RTCPeerConnection> => {
    console.log('🔗 Creating peer connection with:', partnerId);
    console.log('🔍 WebSocket state before getUserMedia:', wsRef.current?.readyState);
    
    // 기존 연결이 있으면 정리
    if (peerConnectionRef.current) {
      console.log('⚠️ Closing existing peer connection');
      peerConnectionRef.current.close();
    }
    
    const pc = new RTCPeerConnection(iceServers);
    peerConnectionRef.current = pc;

    try {
      console.log('🎤 Requesting media devices...');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true
      });
      console.log('✅ Media devices acquired');
      console.log('🔍 WebSocket state after getUserMedia:', wsRef.current?.readyState);
      
      console.log('🔄 Setting localStream ref');
      localStreamRef.current = stream; // ref 사용
      console.log('✅ localStream ref set');
      console.log('🔍 WebSocket state after setting stream:', wsRef.current?.readyState);

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      stream.getTracks().forEach(track => {
        pc.addTrack(track, stream);
        console.log('➕ Added track:', track.kind);
      });
      console.log('🔍 WebSocket state after adding tracks:', wsRef.current?.readyState);
    } catch (error) {
      console.error('❌ 미디어 접근 실패:', error);
      alert('카메라/마이크 접근에 실패했습니다. 권한을 확인해주세요.');
      throw error;
    }

    pc.ontrack = (event: RTCTrackEvent) => {
      console.log('📺 Received remote track:', event.track.kind);
      if (remoteVideoRef.current && event.streams[0]) {
        remoteVideoRef.current.srcObject = event.streams[0];
        console.log('✅ Remote video set');
      }
    };

    pc.onicecandidate = (event: RTCPeerConnectionIceEvent) => {
      // Trickle ICE 비활성화 - ICE candidates를 개별로 전송하지 않음
      // 모든 candidates는 SDP에 포함되어 전송됨
      if (event.candidate) {
        console.log('🧊 ICE candidate generated (will be included in SDP)');
      } else {
        console.log('🧊 ICE gathering complete');
      }
    };

    pc.onconnectionstatechange = () => {
      console.log('🔌 Connection state:', pc.connectionState);
      if (pc.connectionState === 'failed') {
        console.log('❌ Peer connection failed - attempting to restart');
      }
    };

    pc.oniceconnectionstatechange = () => {
      console.log('🧊 ICE connection state:', pc.iceConnectionState);
      if (pc.iceConnectionState === 'connected') {
        setConnectionStatus(''); // 연결 완료 시 메시지 제거
      } else if (pc.iceConnectionState === 'checking') {
        setConnectionStatus('연결 확인 중...');
      }
    };

    return pc;
  };

  const startCall = async (targetUser: string, isInitiator: boolean): Promise<void> => {
    console.log('📞 통화 시작:', targetUser, 'isInitiator:', isInitiator);
    
    // WebSocket 상태 확인
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      console.error('❌ WebSocket이 연결되지 않음');
      alert('서버와 연결이 끊겼습니다. 페이지를 새로고침 해주세요.');
      return;
    }
    
    console.log('🔄 Setting callPartner:', targetUser);
    setCallPartner(targetUser);
    console.log('🔄 Setting inCall: true');
    setInCall(true);
    setConnectionStatus('연결 준비 중...'); // 상태 메시지
    console.log('✅ State updated');

    // 상태 업데이트 후 약간 대기
    await new Promise(resolve => setTimeout(resolve, 100));
    console.log('✅ State settled, WebSocket state:', wsRef.current?.readyState);

    try {
      console.log('🔧 Step 1: Creating peer connection');
      setConnectionStatus('미디어 장치 접근 중...');
      const pc = await createPeerConnection(targetUser);
      console.log('✅ Step 1 완료: Peer connection created');
      console.log('🔍 WebSocket state after createPeerConnection:', wsRef.current?.readyState);

      if (isInitiator) {
        console.log('📤 Step 2: Creating offer');
        setConnectionStatus('통화 연결 중...');
        const offer = await pc.createOffer();
        console.log('✅ Step 2 완료: Offer created, SDP length:', offer.sdp?.length);
        console.log('🔍 WebSocket state after createOffer:', wsRef.current?.readyState);
        
        console.log('📤 Step 3: Setting local description');
        await pc.setLocalDescription(offer);
        console.log('✅ Step 3 완료: Local description set');
        console.log('🔍 WebSocket state after setLocalDescription:', wsRef.current?.readyState);

        // ICE gathering이 완료될 때까지 대기 (최대 2초)
        console.log('⏳ Step 4: Waiting for ICE gathering to complete');
        setConnectionStatus('네트워크 경로 탐색 중...');
        if (pc.iceGatheringState !== 'complete') {
          await new Promise<void>((resolve) => {
            // ICE gathering 완료 이벤트 리스너
            const onGatheringComplete = () => {
              if (pc.iceGatheringState === 'complete') {
                pc.removeEventListener('icegatheringstatechange', onGatheringComplete);
                console.log('✅ ICE gathering complete (event)');
                resolve();
              }
            };
            
            pc.addEventListener('icegatheringstatechange', onGatheringComplete);
            
            // 이미 complete 상태일 수 있음
            if (pc.iceGatheringState === 'complete') {
              pc.removeEventListener('icegatheringstatechange', onGatheringComplete);
              resolve();
              return;
            }
            
            // 타임아웃 2초로 단축
            setTimeout(() => {
              pc.removeEventListener('icegatheringstatechange', onGatheringComplete);
              console.log('⏱️ ICE gathering timeout (2s), proceeding anyway');
              resolve();
            }, 2000);
          });
        }
        console.log('✅ Step 4 완료: ICE gathering complete');

        // WebSocket 상태 재확인
        console.log('🔍 Step 5: Checking WebSocket state');
        console.log('WebSocket readyState:', wsRef.current?.readyState);
        
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          console.error('❌ Offer 전송 실패: WebSocket 닫힘');
          throw new Error('WebSocket connection lost');
        }

        // 최종 SDP (ICE candidates 포함)
        const finalOffer = pc.localDescription;
        if (!finalOffer) {
          throw new Error('Local description is null');
        }

        const offerMessage = JSON.stringify({
          type: 'offer',
          sdp: finalOffer.sdp,
          targetUserId: targetUser
        });
        
        console.log('📤 Step 6: Sending offer with ICE candidates, message length:', offerMessage.length);
        setConnectionStatus('상대방 응답 대기 중...');
        wsRef.current.send(offerMessage);
        console.log('✅ Step 6 완료: Offer sent successfully');
      }
    } catch (error) {
      console.error('❌ 통화 시작 실패:', error);
      console.error('Error stack:', error instanceof Error ? error.stack : 'No stack');
      setConnectionStatus('');
      endCall();
    }
  };

  const handleOffer = async (message: OfferMessage): Promise<void> => {
    console.log('📥 Processing offer from:', message.callerUserId);
    
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      console.error('❌ WebSocket이 연결되지 않음');
      return;
    }
    
    try {
      setCallPartner(message.callerUserId);
      setInCall(true);
      setConnectionStatus('미디어 장치 접근 중...');

      const pc = await createPeerConnection(message.callerUserId);
      
      setConnectionStatus('통화 연결 중...');
      await pc.setRemoteDescription(new RTCSessionDescription({
        type: 'offer',
        sdp: message.sdp
      }));
      console.log('✅ Remote description (offer) set - ICE candidates included in SDP');

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      console.log('✅ Local description (answer) set');

      // ICE gathering이 완료될 때까지 대기 (최대 2초)
      console.log('⏳ Waiting for ICE gathering to complete');
      setConnectionStatus('네트워크 경로 탐색 중...');
      if (pc.iceGatheringState !== 'complete') {
        await new Promise<void>((resolve) => {
          const onGatheringComplete = () => {
            if (pc.iceGatheringState === 'complete') {
              pc.removeEventListener('icegatheringstatechange', onGatheringComplete);
              console.log('✅ ICE gathering complete (event)');
              resolve();
            }
          };
          
          pc.addEventListener('icegatheringstatechange', onGatheringComplete);
          
          if (pc.iceGatheringState === 'complete') {
            pc.removeEventListener('icegatheringstatechange', onGatheringComplete);
            resolve();
            return;
          }
          
          setTimeout(() => {
            pc.removeEventListener('icegatheringstatechange', onGatheringComplete);
            console.log('⏱️ ICE gathering timeout (2s), proceeding anyway');
            resolve();
          }, 2000);
        });
      }
      console.log('✅ ICE gathering done');

      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        console.error('❌ Answer 전송 실패: WebSocket 닫힘');
        throw new Error('WebSocket connection lost');
      }

      const finalAnswer = pc.localDescription;
      if (!finalAnswer) {
        throw new Error('Local description is null');
      }

      setConnectionStatus('응답 전송 중...');
      wsRef.current.send(JSON.stringify({
        type: 'answer',
        sdp: finalAnswer.sdp,
        targetUserId: message.callerUserId
      }));
      
      console.log('✅ Answer sent with all ICE candidates in SDP');
      setConnectionStatus(''); // 연결 완료 시 메시지 제거
    } catch (error) {
      console.error('❌ Offer 처리 실패:', error);
      setConnectionStatus('');
      endCall();
    }
  };

  const handleAnswer = async (message: AnswerMessage): Promise<void> => {
    console.log('📥 Processing answer');
    const pc = peerConnectionRef.current;
    if (pc) {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription({
          type: 'answer',
          sdp: message.sdp
        }));
        console.log('✅ Remote description (answer) set - ICE candidates included in SDP');
      } catch (error) {
        console.error('❌ Answer 처리 실패:', error);
      }
    }
  };

  const handleIceCandidate = async (message: IceCandidateMessage): Promise<void> => {
    const pc = peerConnectionRef.current;
    if (pc && message.candidate) {
      if (pc.remoteDescription) {
        // remoteDescription이 설정되어 있으면 바로 추가
        try {
          await pc.addIceCandidate(new RTCIceCandidate({
            candidate: message.candidate,
            sdpMid: message.sdpMid,
            sdpMLineIndex: message.sdpMLineIndex
          }));
          console.log('✅ ICE candidate added');
        } catch (e) {
          console.error('❌ ICE candidate 추가 실패:', e);
        }
      } else {
        // remoteDescription이 없으면 큐에 저장
        console.log('⏳ Queueing ICE candidate (waiting for remote description)');
        pendingIceCandidatesRef.current.push({
          candidate: message.candidate,
          sdpMid: message.sdpMid,
          sdpMLineIndex: message.sdpMLineIndex
        });
      }
    }
  };

  const callUser = (targetUser: string): void => {
    console.log('📞 Calling user:', targetUser);
    
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      console.error('❌ WebSocket이 연결되지 않음');
      alert('서버와 연결이 끊겼습니다. 페이지를 새로고침 해주세요.');
      return;
    }
    
    wsRef.current.send(JSON.stringify({
      type: 'call',
      callerUserId: username,
      calleeUserId: targetUser
    }));
  };

  const acceptCall = (): void => {
    if (incomingCall && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      console.log('✅ 전화 수락:', incomingCall);
      
      // 먼저 UI 상태 업데이트
      const caller = incomingCall;
      setIncomingCall(null);
      
      // 서버에 수락 메시지 전송
      wsRef.current.send(JSON.stringify({
        type: 'acceptCall',
        callerUserId: caller,
        calleeUserId: username
      }));
      
      console.log('📤 AcceptCall 메시지 전송 완료, Offer 대기 중...');
    }
  };

  const rejectCall = (): void => {
    if (incomingCall) {
      console.log('❌ 전화 거절:', incomingCall);
      wsRef.current?.send(JSON.stringify({
        type: 'cancelCall',
        callerUserId: incomingCall,
        calleeUserId: username
      }));
      setIncomingCall(null);
      
      // 거절 시 미리 준비한 미디어 정리
      if (localStreamRef.current && !inCall) {
        localStreamRef.current.getTracks().forEach(track => track.stop());
        localStreamRef.current = null;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = null;
        }
      }
    }
  };

  const endCall = (): void => {
    console.log('📴 통화 종료');
    
    if (callPartner && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'hangUp',
        userId: username
      }));
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => {
        track.stop();
        console.log('🛑 Stopped track:', track.kind);
      });
      localStreamRef.current = null;
    }

    if (peerConnectionRef.current) {
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }

    setInCall(false);
    setCallPartner(null);
    setVideoEnabled(true);
    setAudioEnabled(true);
    setConnectionStatus(''); // 상태 메시지 초기화
  };

  const toggleVideo = (): void => {
    if (localStreamRef.current) {
      const videoTrack = localStreamRef.current.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.enabled = !videoTrack.enabled;
        setVideoEnabled(videoTrack.enabled);
        console.log('📹 Video:', videoTrack.enabled ? 'ON' : 'OFF');
      }
    }
  };

  const toggleAudio = (): void => {
    if (localStreamRef.current) {
      const audioTrack = localStreamRef.current.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        setAudioEnabled(audioTrack.enabled);
        console.log('🎤 Audio:', audioTrack.enabled ? 'ON' : 'OFF');
      }
    }
  };

  if (!isConnected) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md">
          <h1 className="text-3xl font-bold text-gray-800 mb-6 text-center">
            WebRTC 화상 통화
          </h1>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="이름을 입력하세요"
            className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg mb-4 focus:outline-none focus:border-blue-500 text-gray-800"
            onKeyPress={(e) => e.key === 'Enter' && connectWebSocket()}
          />
          <button
            onClick={connectWebSocket}
            className="w-full bg-blue-500 text-white py-3 rounded-lg font-semibold hover:bg-blue-600 transition"
          >
            접속하기
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-900 text-white p-4">
      {incomingCall && (
        <div className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50">
          <div className="bg-white text-gray-800 rounded-2xl p-8 max-w-sm w-full">
            <h2 className="text-2xl font-bold mb-4 text-center">
              📞 전화가 왔습니다
            </h2>
            <p className="text-center text-lg mb-2">{incomingCall}님이 전화를 걸었습니다</p>
            {preparingMedia && (
              <p className="text-center text-sm text-blue-600 mb-4 flex items-center justify-center gap-2">
                <span className="inline-block w-2 h-2 bg-blue-600 rounded-full animate-pulse"></span>
                카메라 준비 중...
              </p>
            )}
            <div className="flex gap-4 mt-6">
              <button
                onClick={acceptCall}
                disabled={preparingMedia}
                className={`flex-1 ${preparingMedia ? 'bg-gray-400' : 'bg-green-500 hover:bg-green-600'} text-white py-3 rounded-lg font-semibold transition flex items-center justify-center gap-2`}
              >
                <Phone size={20} />
                수락
              </button>
              <button
                onClick={rejectCall}
                className="flex-1 bg-red-500 text-white py-3 rounded-lg font-semibold hover:bg-red-600 transition flex items-center justify-center gap-2"
              >
                <PhoneOff size={20} />
                거절
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-7xl mx-auto">
        <div className="bg-gray-800 rounded-lg p-4 mb-4 flex justify-between items-center">
          <h1 className="text-2xl font-bold">안녕하세요, {username}님!</h1>
          <span className="text-green-400">● 연결됨</span>
        </div>

        {!inCall ? (
          <div className="grid md:grid-cols-3 gap-4">
            <div className="md:col-span-1 bg-gray-800 rounded-lg p-6">
              <h2 className="text-xl font-bold mb-4">접속 중인 사용자</h2>
              {users.length === 0 ? (
                <p className="text-gray-400">다른 사용자가 없습니다</p>
              ) : (
                <div className="space-y-3">
                  {users.map((user) => (
                    <div key={user} className="bg-gray-700 rounded-lg p-4 flex justify-between items-center">
                      <span className="font-semibold">{user}</span>
                      <button
                        onClick={() => callUser(user)}
                        className="bg-green-500 p-2 rounded-full hover:bg-green-600 transition"
                      >
                        <Phone size={20} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="bg-gray-800 rounded-lg p-4">
              <div className="flex justify-between items-center mb-4">
                <div>
                  <h2 className="text-xl font-bold">통화 중: {callPartner}</h2>
                  {connectionStatus && (
                    <p className="text-sm text-blue-400 mt-1 flex items-center gap-2">
                      <span className="inline-block w-2 h-2 bg-blue-400 rounded-full animate-pulse"></span>
                      {connectionStatus}
                    </p>
                  )}
                </div>
                <button
                  onClick={endCall}
                  className="bg-red-500 px-6 py-2 rounded-lg font-semibold hover:bg-red-600 transition flex items-center gap-2"
                >
                  <PhoneOff size={20} />
                  통화 종료
                </button>
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div className="relative bg-black rounded-lg overflow-hidden aspect-video">
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  className="w-full h-full object-cover"
                />
                <div className="absolute bottom-4 left-4 bg-black bg-opacity-50 px-3 py-1 rounded">
                  {callPartner}
                </div>
              </div>

              <div className="relative bg-black rounded-lg overflow-hidden aspect-video">
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
                <div className="absolute bottom-4 left-4 bg-black bg-opacity-50 px-3 py-1 rounded">
                  나 (음소거됨)
                </div>
              </div>
            </div>

            <div className="flex justify-center gap-4">
              <button
                onClick={toggleVideo}
                className={`p-4 rounded-full transition ${
                  videoEnabled ? 'bg-gray-700 hover:bg-gray-600' : 'bg-red-500 hover:bg-red-600'
                }`}
              >
                {videoEnabled ? <Video size={24} /> : <VideoOff size={24} />}
              </button>
              <button
                onClick={toggleAudio}
                className={`p-4 rounded-full transition ${
                  audioEnabled ? 'bg-gray-700 hover:bg-gray-600' : 'bg-red-500 hover:bg-red-600'
                }`}
              >
                {audioEnabled ? <Mic size={24} /> : <MicOff size={24} />}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default WebRTCVideoCall;