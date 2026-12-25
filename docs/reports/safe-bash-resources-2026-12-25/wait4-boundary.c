#define _GNU_SOURCE
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static double cpu(void) { struct timespec t; if(clock_gettime(CLOCK_PROCESS_CPUTIME_ID,&t))exit(2);return t.tv_sec+t.tv_nsec/1e9; }
static void busy(double seconds) { double stop=cpu()+seconds;volatile unsigned long x=1;while(cpu()<stop)x=x*1664525+1013904223; }
static double used(struct rusage u) { return u.ru_utime.tv_sec+u.ru_utime.tv_usec/1e6+u.ru_stime.tv_sec+u.ru_stime.tv_usec/1e6; }
int main(int argc,char **argv) {
 if(argc!=2)return 2;
 int worker=!strcmp(argv[1],"worker"),children=worker?0:atoi(argv[1]);
 if(children<0||children>2)return 2;
 size_t bytes=(worker?64u:16u)*1024*1024;volatile unsigned char *buffer=malloc(bytes);if(!buffer)return 3;
 for(size_t n=0;n<bytes;n+=4096)buffer[n]=(unsigned char)(n/4096+1);
 pid_t pids[2];
 for(int i=0;i<children;i++){pids[i]=fork();if(pids[i]<0)return 4;if(!pids[i]){execl(argv[0],argv[0],"worker",(char*)NULL);_exit(5);}}
 busy(worker?.12:.04);struct timespec pause={.tv_sec=0,.tv_nsec=400000000};nanosleep(&pause,NULL);
 for(int i=0;i<children;i++){int status;if(waitpid(pids[i],&status,0)!=pids[i]||!WIFEXITED(status)||WEXITSTATUS(status))return 6;}
 if(!worker){struct rusage self,descendants;if(getrusage(RUSAGE_SELF,&self)||getrusage(RUSAGE_CHILDREN,&descendants))return 7;
 printf("{\"selfPeakRssBytes\":%ld,\"waitedChildPeakRssBytes\":%ld,\"selfCpuSeconds\":%.6f,\"waitedChildCpuSeconds\":%.6f,\"children\":%d,\"residentParentPayloadBytes\":%zu}\n",self.ru_maxrss*1024L,descendants.ru_maxrss*1024L,used(self),used(descendants),children,bytes);}
 free((void*)buffer);return 0;
}
